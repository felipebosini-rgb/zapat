import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { obterCofre } from "../src/db/chaves.ts";
import type { ComEmpresa, OpcoesComEmpresa, Transacao } from "../src/db/com-empresa.ts";
import { criarEntrevistaConfig } from "../src/db/entrevista.ts";
import { criarModoDonoAcoes, type ModoDonoAcoes } from "../src/db/modo-dono-acoes.ts";
import { criarMudancasConfig } from "../src/db/mudancas-config.ts";
import {
  dispensarPergunta,
  type ModoDaResposta,
  responderPeloPainel,
} from "../src/db/respostas.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  AVISO_FILA_DESCARTADA,
  AVISO_RESUMO_DESCARTADO,
  FECHO_DA_RESPOSTA,
  FECHO_DO_RESUMO,
  TEXTO_ACAO_VENCIDA,
  TEXTO_FILA_DESCARTADA,
  TEXTO_SO_DESTA_VEZ_CEDO,
} from "../src/dominio/modo-dono.ts";
import type { Ramo } from "../src/dominio/ramos.ts";
import { textoParaCliente } from "../src/dominio/respostas.ts";
import { DEFINICOES_FERRAMENTAS_PREPARACAO } from "../src/modo-dono/ferramentas-dono.ts";
import type { PedidoModelo } from "../src/secretaria/modelo.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  fecharAmbiente,
  limparTudo,
} from "./ajudantes/agenda.ts";
import { ferramenta, ferramentas, texto } from "./ajudantes/modelo-falso.ts";
import {
  type CenaDono,
  cenaDono,
  ctxDono,
  envelhecerAcao,
  lerComoConta,
  type MundoLacoDono,
  montarLacoDono,
} from "./ajudantes/modo-dono.ts";
import { mensagensDe } from "./ajudantes/orcamentos.ts";
import { lerResposta, semearPergunta, semearResposta } from "./ajudantes/respostas.ts";
import { abrirConversa, contar, telefoneTeste } from "./ajudantes/secretaria.ts";

/**
 * "Responda assim sempre", PR C, etapa 1: o laço do dono com as respostas guardadas. Caminho inteiro
 * (mensagem do dono, ferramenta, resumo, "sim" ou "só desta vez", texto entregue), com o modelo falso
 * e o banco de verdade. Prova o que o laço decide e o que chega ao cliente.
 */

let a: Ambiente;

beforeAll(async () => {
  a = await abrirAmbiente(4);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const P = "Tem estacionamento?";
const T = "Temos estacionamento ao lado, gratuito para clientes.";
const TEXTO_ENTREGUE = "Pronto. O cliente recebeu a resposta, e eu vou responder assim sempre.";
const TEXTO_SO_DESTA_VEZ_OK = "Pronto. O cliente recebeu a resposta. Não guardei para os próximos.";
const TEXTO_JA_DECIDIDA =
  "Essa pergunta já foi respondida ou dispensada. Nada foi enviado de novo.";
const TEXTO_NAO_DEU_JANELA =
  "Não deu para enviar: já passaram 24 horas da última mensagem do cliente. A pergunta continua na lista.";
const TEXTO_GUARDOU_SEM_ENVIAR =
  "Guardei a resposta. O cliente não recebeu, porque já passaram 24 horas da última mensagem dele.";

interface Caso {
  readonly c: CenaDono;
  readonly conversaCliente: string;
  readonly pergunta: string;
  readonly telefone: number;
}

/** Uma conversa de cliente com a pergunta esperando (janela aberta). */
async function caso(n: number, pergunta = P): Promise<Caso> {
  const c = await cenaDono(a);
  const conversa = await abrirConversa(c.s, c.empresa, { telefone: telefoneTeste(n) });
  const id = await semearPergunta(a, { empresa: c.empresa, id: conversa.id }, pergunta);
  return { c, conversaCliente: conversa.id, pergunta: id, telefone: n };
}

/** Um passo do modelo falso: prepara a resposta à pergunta (o código Q sai do próprio laço). */
const prepararResposta =
  (w: MundoLacoDono, perguntaId: string, resposta: string, extra: Record<string, unknown> = {}) =>
  async () =>
    ferramenta("preparar_resposta", {
      pergunta: await w.cod("pergunta", perguntaId),
      resposta,
      ...extra,
    });

/**
 * Manda a mensagem do dono e devolve a situação e os textos entregues (vazios quando não houve
 * resposta do laço, como na fila). O tipo do resultado não expõe `respostas` fora de "respondida".
 */
async function enviarMsg(
  w: MundoLacoDono,
  mensagem: string,
): Promise<{ readonly situacao: string; readonly respostas: readonly string[] }> {
  const r = await w.enviar(mensagem);
  return { situacao: r.situacao, respostas: r.situacao === "respondida" ? r.respostas : [] };
}

/** Envelhece a ação aberta da conversa (minutos), como o relógio do banco faria. */
async function envelhecerAcaoAberta(k: Caso, minutos: number): Promise<void> {
  const [acao] = await lerComoConta<{ id: string }>(
    a,
    k.c.empresa,
    k.c.conta,
    "SELECT id FROM public.acoes_dono WHERE estado = 'aberta'",
  );
  await envelhecerAcao(a, k.c.empresa, k.c.conta, acao?.id ?? "", minutos);
}

/** Manda o pedido do dono e devolve o último texto que o sistema entregou (o resumo). */
async function pedir(w: MundoLacoDono, pedido = "responde o cliente"): Promise<string> {
  const r = await enviarMsg(w, pedido);
  if (r.situacao !== "respondida") {
    throw new Error(`pedido não respondido: ${r.situacao}`);
  }
  return r.respostas.at(-1) ?? "";
}

/** Só o que a secretária escreveu ao cliente (o autor `secretaria` da conversa dele). */
async function recebeuOCliente(k: Caso): Promise<string[]> {
  return (await mensagensDe(a, k.c.empresa, k.conversaCliente))
    .filter((m) => m.autor === "secretaria")
    .map((m) => m.texto);
}

const respostasAtivas = (c: CenaDono): Promise<number> =>
  contar(a, c.empresa, "respostas_guardadas", "ativa = true");
const mudancasDaEmpresa = (c: CenaDono): Promise<number> => contar(a, c.empresa, "mudancas_config");
const acoesEm = (c: CenaDono, estado: string): Promise<number> =>
  contar(a, c.empresa, "acoes_dono", "estado = $1", [estado]);
const perguntasEsperando = (c: CenaDono): Promise<number> =>
  contar(a, c.empresa, "perguntas_ao_dono", "estado = 'esperando'");

/** Fecha a janela de 24 horas da conversa do cliente (abertura e fim juntos, como em `respostas-acao`). */
async function fecharJanela(k: Caso): Promise<void> {
  await comoDonoAtor(a.dono, k.c.empresa, k.c.conta, async (db) => {
    await db.query("ALTER TABLE public.conversas DISABLE TRIGGER conversas_1_transicao");
    await db.query(
      `UPDATE public.conversas
          SET aberta_em = aberta_em - interval '25 hours',
              janela_fim = janela_fim - interval '25 hours'
        WHERE id = $1`,
      [k.conversaCliente],
    );
    await db.query("ALTER TABLE public.conversas ENABLE TRIGGER conversas_1_transicao");
  });
}

describe("PL-1 a PL-3. o 'sim', o 'só desta vez' e o 'não'", () => {
  it("PL-1: 'sim' envia o texto exato ao cliente, guarda a resposta e responde a pergunta", async () => {
    const k = await caso(301);
    const w = await montarLacoDono(a, (w) => [prepararResposta(w, k.pergunta, T)], { cena: k.c });
    const resumo = await pedir(w);
    expect(resumo).toBe(
      `Um cliente perguntou: "${P}" Vou responder: "${textoParaCliente(P, T)}" ${FECHO_DA_RESPOSTA}`,
    );
    expect(await recebeuOCliente(k)).toEqual([]);
    expect(await respostasAtivas(k.c)).toBe(0);

    const r = await enviarMsg(w, "sim");
    expect(r.situacao).toBe("respondida");
    expect(r.respostas.at(-1)).toBe(TEXTO_ENTREGUE);
    expect(await recebeuOCliente(k)).toEqual([textoParaCliente(P, T)]);
    expect(await respostasAtivas(k.c)).toBe(1);
    expect(await perguntasEsperando(k.c)).toBe(0);
    expect(w.modelo.pedidos).toHaveLength(1);
  });

  it("PL-2: 'só desta vez' envia sem guardar e não chama o modelo nesse turno", async () => {
    const k = await caso(302);
    const w = await montarLacoDono(a, (w) => [prepararResposta(w, k.pergunta, T)], { cena: k.c });
    await pedir(w);
    const r = await enviarMsg(w, "só desta vez");
    expect(r.respostas.at(-1)).toBe(TEXTO_SO_DESTA_VEZ_OK);
    expect(await recebeuOCliente(k)).toEqual([textoParaCliente(P, T)]);
    expect(await respostasAtivas(k.c)).toBe(0);
    expect(await mudancasDaEmpresa(k.c)).toBe(0);
    expect(await perguntasEsperando(k.c)).toBe(0);
    expect(w.modelo.pedidos).toHaveLength(1);
  });

  it("PL-3: 'não' não envia nem guarda; a ação vai descartada e a pergunta segue esperando", async () => {
    const k = await caso(303);
    const w = await montarLacoDono(
      a,
      (w) => [prepararResposta(w, k.pergunta, T), async () => texto("Certo, não respondi.")],
      { cena: k.c },
    );
    await pedir(w);
    await enviarMsg(w, "não");
    expect(await recebeuOCliente(k)).toEqual([]);
    expect(await respostasAtivas(k.c)).toBe(0);
    expect(await acoesEm(k.c, "descartada")).toBe(1);
    expect(await perguntasEsperando(k.c)).toBe(1);
  });
});

describe("PL-4 a PL-6. as variações do 'só desta vez' e a ordem", () => {
  it.each(["não, só desta vez", "sim, só dessa vez"])(
    "PL-6 '%s' vale como 'só desta vez': só envia",
    async (resposta) => {
      const k = await caso(304);
      const w = await montarLacoDono(a, (w) => [prepararResposta(w, k.pergunta, T)], { cena: k.c });
      await pedir(w);
      const r = await enviarMsg(w, resposta);
      expect(r.respostas.at(-1)).toBe(TEXTO_SO_DESTA_VEZ_OK);
      expect(await respostasAtivas(k.c)).toBe(0);
      expect(await recebeuOCliente(k)).toHaveLength(1);
    },
  );

  it("PL-4: 'sim' depois de 15 minutos não vale: o resumo vence e nada é feito", async () => {
    const k = await caso(305);
    const w = await montarLacoDono(a, (w) => [prepararResposta(w, k.pergunta, T)], { cena: k.c });
    await pedir(w);
    const [acao] = await lerComoConta<{ id: string }>(
      a,
      k.c.empresa,
      k.c.conta,
      "SELECT id FROM public.acoes_dono WHERE estado = 'aberta'",
    );
    await envelhecerAcao(a, k.c.empresa, k.c.conta, acao?.id ?? "", 16);
    const r = await enviarMsg(w, "sim");
    expect(r.respostas.at(-1)).toBe(TEXTO_ACAO_VENCIDA);
    expect(await respostasAtivas(k.c)).toBe(0);
    expect(await recebeuOCliente(k)).toEqual([]);
  });
});

describe("PL-7 a PL-8. o 'só desta vez' onde ele não vale", () => {
  it("PL-7: 'só desta vez' num resumo de troca ou desativação não confirma: vai ao modelo", async () => {
    const k = await caso(306);
    const rid = await semearResposta(a, k.c.empresa, k.c.conta, {
      pergunta: P,
      texto: "Sim, temos.",
    });
    const w = await montarLacoDono(
      a,
      (w) => [
        async () =>
          ferramenta("preparar_mudar_resposta", {
            resposta: await w.cod("resposta", rid),
            acao: "desativar",
          }),
        async () => texto("Certo, deixo a resposta como está."),
      ],
      { cena: k.c },
    );
    await pedir(w);
    await enviarMsg(w, "só desta vez");
    expect(await respostasAtivas(k.c)).toBe(1);
    expect(await acoesEm(k.c, "descartada")).toBe(1);
    expect(await recebeuOCliente(k)).toEqual([]);
    expect(w.modelo.pedidos).toHaveLength(2);
  });

  it("PL-8: 'só desta vez' com a resposta preparada sem envio (janela fechada) não envia nem guarda: vai ao modelo", async () => {
    const k = await caso(307);
    await fecharJanela(k);
    const w = await montarLacoDono(
      a,
      (w) => [prepararResposta(w, k.pergunta, T), async () => texto("O cliente já não recebe.")],
      { cena: k.c },
    );
    await pedir(w);
    await enviarMsg(w, "só desta vez");
    expect(await respostasAtivas(k.c)).toBe(0);
    expect(await recebeuOCliente(k)).toEqual([]);
    expect(await acoesEm(k.c, "descartada")).toBe(1);
    expect(w.modelo.pedidos).toHaveLength(2);
  });

  it("PL-7b: 'só desta vez' numa troca ou desativação já vencida não vence com o texto do 'sim': vai ao modelo", async () => {
    const k = await caso(312);
    const rid = await semearResposta(a, k.c.empresa, k.c.conta, {
      pergunta: P,
      texto: "Sim, temos.",
    });
    const w = await montarLacoDono(
      a,
      (w) => [
        async () =>
          ferramenta("preparar_mudar_resposta", {
            resposta: await w.cod("resposta", rid),
            acao: "desativar",
          }),
        async () => texto("Certo, deixo a resposta como está."),
      ],
      { cena: k.c },
    );
    await pedir(w);
    await envelhecerAcaoAberta(k, 16);
    const r = await enviarMsg(w, "só desta vez");
    expect(r.respostas.at(-1)).toBe("Certo, deixo a resposta como está.");
    expect(r.respostas).not.toContain(TEXTO_ACAO_VENCIDA);
    expect(await respostasAtivas(k.c)).toBe(1);
    expect(await acoesEm(k.c, "vencida")).toBe(1);
    expect(await recebeuOCliente(k)).toEqual([]);
    expect(w.modelo.pedidos).toHaveLength(2);
  });

  it("PL-8b: 'só desta vez' numa resposta sem envio já vencida não vence com o texto do 'sim': vai ao modelo", async () => {
    const k = await caso(313);
    await fecharJanela(k);
    const w = await montarLacoDono(
      a,
      (w) => [prepararResposta(w, k.pergunta, T), async () => texto("O cliente já não recebe.")],
      { cena: k.c },
    );
    await pedir(w);
    await envelhecerAcaoAberta(k, 16);
    const r = await enviarMsg(w, "só desta vez");
    expect(r.respostas.at(-1)).toBe("O cliente já não recebe.");
    expect(r.respostas).not.toContain(TEXTO_ACAO_VENCIDA);
    expect(await respostasAtivas(k.c)).toBe(0);
    expect(await acoesEm(k.c, "vencida")).toBe(1);
    expect(await recebeuOCliente(k)).toEqual([]);
    expect(w.modelo.pedidos).toHaveLength(2);
  });
});

describe("PL-9 a PL-11. a fila e a espera", () => {
  it("PL-9: duas respostas na mesma mensagem; 'só desta vez' na primeira só envia, e o resumo da segunda aparece em seguida", async () => {
    const k = await caso(308);
    const outra = await abrirConversa(k.c.s, k.c.empresa, { telefone: telefoneTeste(309) });
    const p2 = await semearPergunta(a, { empresa: k.c.empresa, id: outra.id }, "Aceita Pix?");
    const w = await montarLacoDono(
      a,
      (w) => [
        async () =>
          ferramentas([
            {
              nome: "preparar_resposta",
              entrada: { pergunta: await w.cod("pergunta", k.pergunta), resposta: T },
            },
            {
              nome: "preparar_resposta",
              entrada: { pergunta: await w.cod("pergunta", p2), resposta: "Aceitamos Pix." },
            },
          ]),
      ],
      { cena: k.c },
    );
    const primeiro = await enviarMsg(w, "responde os dois clientes");
    const resumoDoPrimeiro = primeiro.respostas.find((x) => x.endsWith(FECHO_DA_RESPOSTA)) ?? "";
    expect(resumoDoPrimeiro).toContain(`Vou responder: "${textoParaCliente(P, T)}"`);
    const r = await enviarMsg(w, "só desta vez");
    expect(r.respostas).toContain(TEXTO_SO_DESTA_VEZ_OK);
    const segundo = r.respostas.at(-1) ?? "";
    expect(segundo).toContain("Aceita Pix?");
    expect(segundo.endsWith(FECHO_DA_RESPOSTA)).toBe(true);
    expect(await respostasAtivas(k.c)).toBe(0);
    expect(await recebeuOCliente(k)).toHaveLength(1);
  });

  it("PL-10: 'só desta vez' antes da espera, num resumo que veio da fila: não vale, a ação segue aberta", async () => {
    const k = await caso(310);
    const outra = await abrirConversa(k.c.s, k.c.empresa, { telefone: telefoneTeste(311) });
    const p2 = await semearPergunta(a, { empresa: k.c.empresa, id: outra.id }, "Aceita Pix?");
    const w = await montarLacoDono(
      a,
      (w) => [
        async () =>
          ferramentas([
            {
              nome: "preparar_resposta",
              entrada: { pergunta: await w.cod("pergunta", k.pergunta), resposta: T },
            },
            {
              nome: "preparar_resposta",
              entrada: { pergunta: await w.cod("pergunta", p2), resposta: "Aceitamos Pix." },
            },
          ]),
      ],
      { cena: k.c, esperaDoResumoDaFilaMs: 1_500 },
    );
    await pedir(w);
    await enviarMsg(w, "sim");
    const r = await enviarMsg(w, "só desta vez");
    expect(r.respostas.at(-1)).toBe(TEXTO_SO_DESTA_VEZ_CEDO);
    expect(await acoesEm(k.c, "aberta")).toBe(1);
    expect(await respostasAtivas(k.c)).toBe(1);
    expect(w.modelo.pedidos).toHaveLength(1);
    // T3 (correção 1): o "sim" guardou a de P (uma linha no histórico). O resumo da fila (a outra pergunta)
    // segue aberto; depois da espera, o "só desta vez" dele vale: envia, e não guarda nada.
    // A espera da fila é medida pela mensagem do resumo (não pela ação): passa-se de verdade, 1,5 s.
    await new Promise((resolve) => setTimeout(resolve, 1_600));
    await enviarMsg(w, "só desta vez");
    const outraCliente: Caso = { c: k.c, conversaCliente: outra.id, pergunta: p2, telefone: 311 };
    expect(await recebeuOCliente(outraCliente)).toEqual([
      textoParaCliente("Aceita Pix?", "Aceitamos Pix."),
    ]);
    expect(await recebeuOCliente(k)).toEqual([textoParaCliente(P, T)]);
    expect(await respostasAtivas(k.c)).toBe(1);
    expect(await mudancasDaEmpresa(k.c)).toBe(1);
  });
});

describe("PL-12 a PL-13. o painel e a janela entre o resumo e a resposta", () => {
  it("PL-12: o painel respondeu antes do 'sim': nada vai ao cliente, e a frase é a de já decidida", async () => {
    const k = await caso(312);
    const w = await montarLacoDono(a, (w) => [prepararResposta(w, k.pergunta, T)], { cena: k.c });
    await pedir(w);
    await dispensarPergunta(k.c.empresa, k.pergunta, k.c.conta);
    const r = await enviarMsg(w, "sim");
    expect(r.respostas.at(-1)).toBe(TEXTO_JA_DECIDIDA);
    expect(await recebeuOCliente(k)).toEqual([]);
    expect(await respostasAtivas(k.c)).toBe(0);
  });

  it("PL-13a: a janela fecha entre o resumo e o 'sim': guarda e diz que o cliente não recebeu", async () => {
    const k = await caso(313);
    const w = await montarLacoDono(a, (w) => [prepararResposta(w, k.pergunta, T)], { cena: k.c });
    await pedir(w);
    await fecharJanela(k);
    const r = await enviarMsg(w, "sim");
    expect(r.respostas.at(-1)).toBe(TEXTO_GUARDOU_SEM_ENVIAR);
    expect(await respostasAtivas(k.c)).toBe(1);
    expect(await recebeuOCliente(k)).toEqual([]);
  });

  it("PL-13b: a janela fecha entre o resumo e o 'só desta vez': diz que não deu e a pergunta segue na lista", async () => {
    const k = await caso(314);
    const w = await montarLacoDono(
      a,
      (w) => [prepararResposta(w, k.pergunta, T), async () => texto("Ok.")],
      { cena: k.c },
    );
    await pedir(w);
    await fecharJanela(k);
    const r = await enviarMsg(w, "só desta vez");
    expect(r.respostas.at(-1)).toBe(TEXTO_NAO_DEU_JANELA);
    expect(await perguntasEsperando(k.c)).toBe(1);
    expect(await recebeuOCliente(k)).toEqual([]);
  });
});

describe("PL-14. o resumo sem envio não leva o fecho da resposta", () => {
  it("com a janela fechada, o fecho é o do resumo comum", async () => {
    const k = await caso(315);
    await fecharJanela(k);
    const w = await montarLacoDono(a, (w) => [prepararResposta(w, k.pergunta, T)], { cena: k.c });
    const resumo = await pedir(w);
    expect(resumo.endsWith(FECHO_DO_RESUMO)).toBe(true);
    expect(resumo).toContain("Guardo para os próximos?");
  });
});

// ---------------------------------------------------------------------------------------------
// Rodada 2 da etapa 1: os casos de laço que faltavam (L4, L5, L7, L11 a L17 do briefing)
// ---------------------------------------------------------------------------------------------

const LINK = "https://painel.teste.local/painel/secretaria/comecar";
const MARCA_FINAL = (sql: string): boolean => sql.includes("alvo_id = $7");

/**
 * Um `ComEmpresa` que cai na execução da ação, como em `respostas-acao` (RA-8): antes do COMMIT (nada
 * fica) ou depois (só a resposta se perde). Só a transação com ator é espiada.
 */
function quedaNaExecucao(
  marca: (sql: string) => boolean,
  momento: "antes" | "depois",
  quedas: { n: number },
): ComEmpresa {
  return async <T>(
    empresaId: EmpresaId,
    fn: (tx: Transacao) => Promise<T>,
    opcoes?: OpcoesComEmpresa,
  ): Promise<T> => {
    if (opcoes?.atorId === undefined) {
      return a.comEmpresa(empresaId, fn, opcoes);
    }
    let viu = false;
    const espiar = (tx: Transacao): Transacao =>
      ({
        query: <L extends Record<string, unknown> = Record<string, unknown>>(
          sql: string,
          valores?: readonly unknown[],
        ) => {
          if (marca(sql)) {
            viu = true;
          }
          return tx.query<L>(sql, valores);
        },
      }) as unknown as Transacao;
    if (momento === "antes") {
      return a.comEmpresa(
        empresaId,
        async (tx) => {
          const r = await fn(espiar(tx));
          if (viu) {
            quedas.n += 1;
            throw new Error("queda antes do COMMIT");
          }
          return r;
        },
        opcoes,
      );
    }
    const r = await a.comEmpresa(empresaId, (tx) => fn(espiar(tx)), opcoes);
    if (viu) {
      quedas.n += 1;
      throw new Error("queda depois do COMMIT");
    }
    return r;
  };
}

/** A mesma cena, com a execução das ações caindo na conexão. */
function cenaComQueda(
  c: CenaDono,
  momento: "antes" | "depois",
): { readonly cena: CenaDono; readonly quedas: { n: number } } {
  const quedas = { n: 0 };
  const acoes = criarModoDonoAcoes({
    comEmpresa: quedaNaExecucao(MARCA_FINAL, momento, quedas),
    cofre: obterCofre(),
  });
  return { cena: { ...c, m: { ...c.m, acoes } }, quedas };
}

/** Os textos de todos os blocos de um pedido ao modelo (o sistema põe os avisos em blocos de texto). */
function textosDoPedido(pedido: PedidoModelo | undefined): string[] {
  return (pedido?.mensagens ?? [])
    .flatMap((m) => m.blocos)
    .flatMap((b) => (b.type === "text" && typeof b.text === "string" ? [b.text] : []));
}

/** O id da resposta ativa mais recente da empresa (uma só, nos casos deste bloco). */
async function idDaRespostaAtiva(k: Caso): Promise<string> {
  const [linha] = await lerComoConta<{ id: string }>(
    a,
    k.c.empresa,
    k.c.conta,
    "SELECT id FROM public.respostas_guardadas WHERE ativa = true ORDER BY criada_em DESC, id DESC LIMIT 1",
  );
  return linha?.id ?? "";
}

/** O id da mudança mais recente da empresa (a que a conversa acabou de gravar). */
async function ultimaMudanca(k: Caso): Promise<string> {
  const [linha] = await lerComoConta<{ id: string }>(
    a,
    k.c.empresa,
    k.c.conta,
    "SELECT id FROM public.mudancas_config ORDER BY criado_em DESC, id DESC LIMIT 1",
  );
  return linha?.id ?? "";
}

/** Desfaz uma mudança como o painel faria (a conta do dono da cena). */
async function desfazerMudanca(k: Caso, mudancaId: string): Promise<boolean> {
  const r = await criarMudancasConfig({ comEmpresa: a.comEmpresa }).desfazer(
    k.c.empresa,
    k.c.conta,
    mudancaId,
  );
  return r.ok;
}

/** Preço de tabela do serviço da cena, em centavos. */
async function precoDoServico(w: MundoLacoDono): Promise<number> {
  const [linha] = await lerComoConta<{ p: number }>(
    a,
    w.c.empresa,
    w.c.conta,
    "SELECT preco_centavos::int AS p FROM public.servicos WHERE id = $1",
    [w.c.servico],
  );
  return Number(linha?.p);
}

describe("L4 (rodada 2). 'só desta vez' depois dos 15 minutos", () => {
  it("L4: o texto do vencido, nada enviado nem guardado, e a ação vai vencida", async () => {
    const k = await caso(321);
    const w = await montarLacoDono(a, (w) => [prepararResposta(w, k.pergunta, T)], { cena: k.c });
    await pedir(w);
    await envelhecerAcaoAberta(k, 16);
    const r = await enviarMsg(w, "só desta vez");
    expect(r.respostas.at(-1)).toBe(TEXTO_ACAO_VENCIDA);
    expect(await respostasAtivas(k.c)).toBe(0);
    expect(await mudancasDaEmpresa(k.c)).toBe(0);
    expect(await recebeuOCliente(k)).toEqual([]);
    expect(await acoesEm(k.c, "vencida")).toBe(1);
    expect(w.modelo.pedidos).toHaveLength(1);
  });
});

describe("L5 (rodada 2). 'sim' e 'só desta vez' pendentes no mesmo turno", () => {
  it.each([
    ["o 'sim' chega primeiro", "sim", "só desta vez"],
    ["o 'só desta vez' chega primeiro", "só desta vez", "sim"],
  ])(
    "L5, %s: o turno envia uma vez, guarda nada e não tem histórico",
    async (_rotulo, antes, depois) => {
      const k = await caso(322);
      const w = await montarLacoDono(a, (w) => [prepararResposta(w, k.pergunta, T)], { cena: k.c });
      await pedir(w);
      // As duas ficam pendentes (gravadas, ainda não tratadas) e o turno as pega juntas.
      await w.c.m.conversas.gravarMensagemDono(ctxDono(await w.conversa()), antes);
      const r = await enviarMsg(w, depois);
      expect(r.respostas.at(-1)).toBe(TEXTO_SO_DESTA_VEZ_OK);
      expect(await recebeuOCliente(k)).toEqual([textoParaCliente(P, T)]);
      expect(await respostasAtivas(k.c)).toBe(0);
      expect(await mudancasDaEmpresa(k.c)).toBe(0);
      expect(await perguntasEsperando(k.c)).toBe(0);
      expect(w.modelo.pedidos).toHaveLength(1);
    },
  );
});

describe("L7 (rodada 2). 'só desta vez' num resumo de preço de verdade", () => {
  it("L7: não confirma; o preço no banco não muda; o modelo é chamado", async () => {
    const w = await montarLacoDono(a, (w) => [
      async () =>
        ferramenta("preparar_preco", {
          itens: [
            {
              servico: await w.cod("servico", w.c.servico),
              valor_escrito_pelo_dono: "55",
              tipo: "fixo",
            },
          ],
        }),
      texto("Certo, o preço segue o mesmo."),
    ]);
    const precoAntes = await precoDoServico(w);
    // O valor tem de estar na mensagem do dono (R18): por isso o pedido diz 55.
    const resumoDoPreco = await pedir(w, "o corte passa a 55");
    expect(resumoDoPreco).toContain("Mudar o preço de Corte de R$ 50,00 para R$ 55,00");
    const r = await enviarMsg(w, "só desta vez");
    expect(r.respostas.at(-1)).toBe("Certo, o preço segue o mesmo.");
    expect(await precoDoServico(w)).toBe(precoAntes);
    expect(await contar(a, w.c.empresa, "mudancas_config", "tipo = 'mudar_preco'")).toBe(0);
    expect(await acoesEm(w.c, "descartada")).toBe(1);
    expect(w.modelo.pedidos).toHaveLength(2);
  });
});

describe("L11 (rodada 2). outra mensagem do dono entre o resumo e o 'só desta vez'", () => {
  it("L11a: uma já tratada no meio (molde de modo-dono-laco): não executa", async () => {
    const k = await caso(323);
    const w = await montarLacoDono(
      a,
      (w) => [prepararResposta(w, k.pergunta, T), texto("Tudo bem, diga.")],
      { cena: k.c },
    );
    await pedir(w);
    const ctx = ctxDono(await w.conversa());
    await w.c.m.conversas.gravarMensagemDono(ctx, "espera um pouco");
    const pendentes = await w.c.m.conversas.pendentesDoDono(ctx);
    const vez = await w.c.m.conversas.pegarVez(ctx);
    if (vez === null) {
      throw new Error("sem vez");
    }
    await w.c.m.conversas.marcarProcessadas(
      vez,
      pendentes.map((p) => p.id),
    );
    await w.c.m.conversas.soltarVez(vez);

    const r = await enviarMsg(w, "só desta vez");
    expect(r.respostas.at(-1)).toBe("Tudo bem, diga.");
    expect(await respostasAtivas(k.c)).toBe(0);
    expect(await mudancasDaEmpresa(k.c)).toBe(0);
    expect(await recebeuOCliente(k)).toEqual([]);
    expect(await acoesEm(k.c, "descartada")).toBe(1);
    expect(w.modelo.pedidos).toHaveLength(2);
  });

  it("L11b: outra mensagem qualquer no mesmo turno: não executa, e o turno vai ao modelo", async () => {
    const k = await caso(324);
    const w = await montarLacoDono(
      a,
      (w) => [prepararResposta(w, k.pergunta, T), texto("Tudo bem, diga.")],
      { cena: k.c },
    );
    await pedir(w);
    await w.c.m.conversas.gravarMensagemDono(ctxDono(await w.conversa()), "e também a Bia");

    const r = await enviarMsg(w, "só desta vez");
    expect(r.respostas.at(-1)).toBe("Tudo bem, diga.");
    expect(await respostasAtivas(k.c)).toBe(0);
    expect(await mudancasDaEmpresa(k.c)).toBe(0);
    expect(await recebeuOCliente(k)).toEqual([]);
    expect(await acoesEm(k.c, "descartada")).toBe(1);
    expect(w.modelo.pedidos).toHaveLength(2);
  });
});

describe("L12 (rodada 2). o painel responde antes do 'sim' ou do 'só desta vez'", () => {
  it.each<[string, ModoDaResposta, number]>([
    ["sim", "guardar", 1],
    ["só desta vez", "so_desta_vez", 0],
  ])(
    "L12 com '%s': a resposta do painel vai uma vez só ao cliente, e a frase é a de já decidida",
    async (fala, modo, ativas) => {
      const k = await caso(325);
      const w = await montarLacoDono(a, (w) => [prepararResposta(w, k.pergunta, T)], {
        cena: k.c,
      });
      await pedir(w);
      const painel = await responderPeloPainel({
        empresaId: k.c.empresa,
        conta: k.c.conta,
        perguntaId: k.pergunta,
        texto: "Sim, temos.",
        perguntaGuardada: P,
        modo,
        substitui: null,
      });
      expect(painel.ok).toBe(true);
      expect(await recebeuOCliente(k)).toHaveLength(1);

      const r = await enviarMsg(w, fala);
      expect(r.respostas.at(-1)).toBe(TEXTO_JA_DECIDIDA);
      expect(await recebeuOCliente(k)).toHaveLength(1);
      expect(await respostasAtivas(k.c)).toBe(ativas);
      expect(await perguntasEsperando(k.c)).toBe(0);
    },
  );
});

describe("L14 (rodada 2). queda da conexão depois do COMMIT, pelo laço", () => {
  it("L14 guardada e enviada: 'feito' com o texto certo, uma mensagem ao cliente", async () => {
    const k = await caso(326);
    const queda = cenaComQueda(k.c, "depois");
    const w = await montarLacoDono(a, (w) => [prepararResposta(w, k.pergunta, T)], {
      cena: queda.cena,
    });
    await pedir(w);
    const r = await enviarMsg(w, "sim");
    expect(queda.quedas.n).toBe(1);
    expect(r.respostas.at(-1)).toBe(TEXTO_ENTREGUE);
    expect(await recebeuOCliente(k)).toEqual([textoParaCliente(P, T)]);
    expect(await respostasAtivas(k.c)).toBe(1);
    expect(await mudancasDaEmpresa(k.c)).toBe(1);
  });

  it("L14 só desta vez: 'feito' com o texto de só desta vez, sem guardar", async () => {
    const k = await caso(327);
    const queda = cenaComQueda(k.c, "depois");
    const w = await montarLacoDono(a, (w) => [prepararResposta(w, k.pergunta, T)], {
      cena: queda.cena,
    });
    await pedir(w);
    const r = await enviarMsg(w, "só desta vez");
    expect(queda.quedas.n).toBe(1);
    expect(r.respostas.at(-1)).toBe(TEXTO_SO_DESTA_VEZ_OK);
    expect(await recebeuOCliente(k)).toEqual([textoParaCliente(P, T)]);
    expect(await respostasAtivas(k.c)).toBe(0);
    expect(await mudancasDaEmpresa(k.c)).toBe(0);
  });
});

describe("L15 (rodada 2). desfazer o que a conversa fez", () => {
  it("L15 criação: o desfazer desativa a resposta e não a apaga", async () => {
    const k = await caso(328);
    const w = await montarLacoDono(a, (w) => [prepararResposta(w, k.pergunta, T)], { cena: k.c });
    await pedir(w);
    await enviarMsg(w, "sim");
    const id = await idDaRespostaAtiva(k);
    expect(await desfazerMudanca(k, await ultimaMudanca(k))).toBe(true);
    expect(await lerResposta(a, k.c.empresa, id)).toMatchObject({ ativa: false, texto: T });
    expect(await respostasAtivas(k.c)).toBe(0);
  });

  it("L15 troca: o desfazer devolve o texto de antes e a resposta segue ativa", async () => {
    const k = await caso(329);
    const rid = await semearResposta(a, k.c.empresa, k.c.conta, {
      pergunta: P,
      texto: "Sim, na rua de trás.",
    });
    const w = await montarLacoDono(
      a,
      (w) => [
        async () =>
          ferramenta("preparar_resposta", {
            pergunta: await w.cod("pergunta", k.pergunta),
            resposta: T,
            substitui: await w.cod("resposta", rid),
          }),
      ],
      { cena: k.c },
    );
    await pedir(w);
    await enviarMsg(w, "sim");
    expect(await lerResposta(a, k.c.empresa, rid)).toMatchObject({ ativa: true, texto: T });

    expect(await desfazerMudanca(k, await ultimaMudanca(k))).toBe(true);
    expect(await lerResposta(a, k.c.empresa, rid)).toMatchObject({
      ativa: true,
      texto: "Sim, na rua de trás.",
    });
  });

  it("L15 desativação: o desfazer reativa a resposta", async () => {
    const k = await caso(330);
    const rid = await semearResposta(a, k.c.empresa, k.c.conta, {
      pergunta: P,
      texto: "Sim, temos.",
    });
    const w = await montarLacoDono(
      a,
      (w) => [
        async () =>
          ferramenta("preparar_mudar_resposta", {
            resposta: await w.cod("resposta", rid),
            acao: "desativar",
          }),
      ],
      { cena: k.c },
    );
    await pedir(w);
    await enviarMsg(w, "sim");
    expect(await lerResposta(a, k.c.empresa, rid)).toMatchObject({ ativa: false });

    expect(await desfazerMudanca(k, await ultimaMudanca(k))).toBe(true);
    expect(await lerResposta(a, k.c.empresa, rid)).toMatchObject({
      ativa: true,
      texto: "Sim, temos.",
    });
  });
});

describe("L16 (rodada 2). a conversa em preparação (configuração guiada)", () => {
  it("L16: as duas ferramentas existem na preparação, e 'só desta vez' só envia", async () => {
    const k = await caso(331);
    const ent = criarEntrevistaConfig({ comEmpresa: a.comEmpresa });
    const ramo: Ramo = "barbearia";
    await ent.iniciar(k.c.empresa, k.c.conta, ramo);
    const w = await montarLacoDono(
      a,
      (w) => [prepararResposta(w, k.pergunta, T), texto("Certo.")],
      { cena: k.c, entrevista: ent, linkDeComecar: LINK },
    );
    await pedir(w);
    expect(w.modelo.pedidos[0]?.ferramentas).toEqual(DEFINICOES_FERRAMENTAS_PREPARACAO);
    const nomes = (w.modelo.pedidos[0]?.ferramentas ?? []).map((f) => f.name);
    expect(nomes).toEqual(expect.arrayContaining(["preparar_resposta", "preparar_mudar_resposta"]));

    const r = await enviarMsg(w, "só desta vez");
    // A confirmação vem primeiro; depois a configuração segue para o próximo passo (a oferta de ligar).
    expect(r.respostas.at(0)).toBe(TEXTO_SO_DESTA_VEZ_OK);
    expect(await recebeuOCliente(k)).toEqual([textoParaCliente(P, T)]);
    expect(await respostasAtivas(k.c)).toBe(0);
    expect(await mudancasDaEmpresa(k.c)).toBe(0);
  });
});

describe("L17 (rodada 2). opcao_invalida com um pedido na fila", () => {
  it("L17: a ação cai, nada é enviado, um só texto da fila, e o modelo vê os dois avisos", async () => {
    const k = await caso(332);
    const outra = await abrirConversa(k.c.s, k.c.empresa, { telefone: telefoneTeste(333) });
    const p2 = await semearPergunta(a, { empresa: k.c.empresa, id: outra.id }, "Aceita Pix?");
    // Só o executar troca: a ação não aceita a opção, como se o banco tivesse recusado.
    const acoes: ModoDonoAcoes = {
      ...k.c.m.acoes,
      executarAcao: async () => ({ ok: false, motivo: "opcao_invalida" }),
    };
    const cena: CenaDono = { ...k.c, m: { ...k.c.m, acoes } };
    const w = await montarLacoDono(
      a,
      (w) => [
        async () =>
          ferramentas([
            {
              nome: "preparar_resposta",
              entrada: { pergunta: await w.cod("pergunta", k.pergunta), resposta: T },
            },
            {
              nome: "preparar_resposta",
              entrada: { pergunta: await w.cod("pergunta", p2), resposta: "Aceitamos Pix." },
            },
          ]),
        texto("Certo."),
      ],
      { cena },
    );
    await enviarMsg(w, "responde os dois clientes");

    const r = await enviarMsg(w, "só desta vez");
    expect(r.respostas.filter((x) => x === TEXTO_FILA_DESCARTADA)).toHaveLength(1);
    expect(r.respostas.at(-1)).toBe("Certo.");
    expect(await acoesEm(k.c, "descartada")).toBe(1);
    expect(await respostasAtivas(k.c)).toBe(0);
    expect(await recebeuOCliente(k)).toEqual([]);
    expect(await perguntasEsperando(k.c)).toBe(2);
    expect(w.modelo.pedidos).toHaveLength(2);
    expect(textosDoPedido(w.modelo.pedidos.at(-1))).toEqual(
      expect.arrayContaining([AVISO_RESUMO_DESCARTADO, AVISO_FILA_DESCARTADA]),
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Correção 1 (PR C): T3 (a pergunta guardada diferente no histórico) e C1 (o modelo não diz que respondeu)
// ---------------------------------------------------------------------------------------------

describe("T3 e C1 (correção 1): o histórico da pergunta guardada e a frase que afirma resposta", () => {
  it("T3 L1: com pergunta guardada diferente, a linha de mudancas_config (resumo e itens) não traz a pergunta original", async () => {
    const guardada = "Tem estacionamento para clientes?";
    const k = await caso(350);
    const w = await montarLacoDono(
      a,
      (w) => [prepararResposta(w, k.pergunta, T, { pergunta_guardada: guardada })],
      { cena: k.c },
    );
    await pedir(w);
    const r = await enviarMsg(w, "sim");
    expect(r.respostas.at(-1)).toBe(TEXTO_ENTREGUE);
    expect(await recebeuOCliente(k)).toEqual([textoParaCliente(P, T)]);
    const linhas = await lerComoConta<{ resumo: string; itens: string }>(
      a,
      k.c.empresa,
      k.c.conta,
      "SELECT resumo, itens::text AS itens FROM public.mudancas_config WHERE tipo = 'guardar_resposta'",
    );
    expect(linhas).toHaveLength(1);
    for (const l of linhas) {
      expect(l.resumo).toContain(guardada);
      expect(l.resumo).not.toContain(P);
      expect(l.itens).toContain(guardada);
      expect(l.itens).not.toContain(P);
    }
  });

  it("T2c laço: trocar a resposta e confirmar com 'sim' muda só o texto; a pergunta guardada fica como estava no banco", async () => {
    const k = await caso(352);
    const idResposta = await semearResposta(a, k.c.empresa, k.c.conta, {
      pergunta: P,
      texto: "Sim, temos.",
    });
    const w = await montarLacoDono(
      a,
      (w) => [
        async () =>
          ferramenta("preparar_mudar_resposta", {
            resposta: await w.cod("resposta", idResposta),
            acao: "trocar",
            texto: T,
          }),
      ],
      { cena: k.c },
    );
    const resumo = await pedir(w);
    expect(resumo).toBe(
      `Troco a resposta de "${P}": hoje é "Sim, temos.", passa a ser "${T}". ${FECHO_DO_RESUMO}`,
    );
    const r = await enviarMsg(w, "sim");
    expect(r.situacao).toBe("respondida");
    const depois = await lerResposta(a, k.c.empresa, idResposta);
    expect(depois?.pergunta).toBe(P);
    expect(depois?.texto).toBe(T);
    expect(await mudancasDaEmpresa(k.c)).toBe(1);
  });

  it("C1: o modelo escreve 'Pronto, respondi o cliente e guardei a resposta': o dono não recebe a frase e nada é enviado", async () => {
    const k = await caso(351);
    // Pergunta comum do dono (sem preparar nada): o modelo responde com texto livre, e a guarda barra.
    const w = await montarLacoDono(
      a,
      () => [
        async () => texto("Pronto, respondi o cliente e guardei a resposta para os próximos."),
        async () => texto("Quer que eu prepare a resposta de novo?"),
      ],
      { cena: k.c },
    );
    const r = await enviarMsg(w, "tem alguma pergunta de cliente esperando?");
    expect(r.situacao).toBe("respondida");
    expect(r.respostas).toEqual(["Quer que eu prepare a resposta de novo?"]);
    expect(w.modelo.pedidos).toHaveLength(2);
    expect(await recebeuOCliente(k)).toEqual([]);
    expect(await respostasAtivas(k.c)).toBe(0);
    expect(await mudancasDaEmpresa(k.c)).toBe(0);
    expect(await perguntasEsperando(k.c)).toBe(1);
  });
});
