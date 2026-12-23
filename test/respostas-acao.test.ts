import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { obterCofre } from "../src/db/chaves.ts";
import type { ComEmpresa, OpcoesComEmpresa, Transacao } from "../src/db/com-empresa.ts";
import {
  criarModoDonoAcoes,
  type EntradaGuardarResposta,
  type EntradaMudanca,
  type Preparo,
} from "../src/db/modo-dono-acoes.ts";
import type { VezDono } from "../src/db/modo-dono-conversas.ts";
import { criarMudancasConfig } from "../src/db/mudancas-config.ts";
import { ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { TEXTO_ACAO_INTERROMPIDA } from "../src/dominio/modo-dono.ts";
import type { ItemMudanca } from "../src/dominio/mudancas.ts";
import { textoParaCliente } from "../src/dominio/respostas.ts";
import {
  type Ambiente,
  abrirAmbiente,
  cifradoDeTeste,
  comoDonoAtor,
  fecharAmbiente,
  limparTudo,
  prepararCifra,
} from "./ajudantes/agenda.ts";
import {
  abrirConversaDono,
  type CenaDono,
  cenaDono,
  envelhecerAcao,
  lerComoConta,
  mundoDono,
  preparoOk,
  semearConta,
  vezDono,
} from "./ajudantes/modo-dono.ts";
import {
  contarComoDono,
  encherAte,
  lerPergunta,
  lerResposta,
  mensagensDe,
  pegarVezDe,
  respostasDe,
  semearPergunta,
  semearResposta,
} from "./ajudantes/respostas.ts";
import { inserirConversaDireta, telefoneReal } from "./ajudantes/secretaria.ts";

/**
 * Responder pelo Modo Dono (PR C, etapa 3b): `prepararGuardarResposta` e `executarAcao` com a
 * resposta guardada, a opção "só desta vez", a janela de 24 horas, as travas, a queda da conexão e a
 * varredura LGPD (a pergunta original nunca fica em claro). Ids `RA-…`.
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

type Linha = Record<string, unknown>;

const TEXTO_ENTREGUE = "Pronto. O cliente recebeu a resposta, e eu vou responder assim sempre.";
const TEXTO_NAO_ENTREGUE =
  "Guardei a resposta. O cliente não recebeu, porque já passaram 24 horas da última mensagem dele.";
const TEXTO_SO_DESTA_VEZ = "Pronto. O cliente recebeu a resposta. Não guardei para os próximos.";
const TEXTO_LISTA_CHEIA =
  "A lista de respostas está cheia (4.000 letras). Desative uma antes de guardar outra. Nada foi enviado.";
const TEXTO_JA_DECIDIDO =
  "Essa pergunta já foi respondida ou dispensada. Nada foi enviado de novo.";
const TEXTO_JANELA =
  "Não deu para enviar: já passaram 24 horas da última mensagem do cliente. A pergunta continua na lista.";
const PERGUNTA_GUARDADA = "Tem estacionamento?";
const PERGUNTA_ORIGINAL = "Tem estacionamento?";
const TEXTO_RESPOSTA = "Temos estacionamento ao lado, gratuito para clientes.";

interface Mundo {
  readonly c: CenaDono;
  readonly ctx: VezDono;
}

async function mundo(): Promise<Mundo> {
  const c = await cenaDono(a);
  const ctx = await vezDono(c, await abrirConversaDono(c));
  return { c, ctx };
}

/** Uma conversa de cliente com janela aberta, e uma pergunta dela ao dono. */
async function clienteComPergunta(
  m: Mundo,
  n: number,
  pergunta: string = PERGUNTA_ORIGINAL,
): Promise<{ readonly conversa: string; readonly pergunta: string }> {
  const conversa = await inserirConversaDireta(a, m.c.empresa, { telefone: telefoneReal(n) });
  const id = await semearPergunta(a, { empresa: m.c.empresa, id: conversa }, pergunta);
  return { conversa, pergunta: id };
}

function criar(id: string, pergunta: string, texto: string): ItemMudanca {
  return { alvo: "resposta", id, nome: pergunta, antes: null, depois: { pergunta, texto } };
}

/** A entrada do preparo: o resumo mostra a pergunta e a resposta exata que vai ao cliente. */
function entrada(
  original: string,
  perguntaId: string,
  itens: readonly ItemMudanca[],
  texto: string,
  enviar = true,
): EntradaGuardarResposta {
  const aoCliente = textoParaCliente(original, texto);
  return {
    perguntaId,
    enviar,
    itens,
    resumo: `Um cliente perguntou: "${original}". Vou responder: "${aoCliente}". Quer que eu responda assim sempre?`,
    rotulo: PERGUNTA_GUARDADA,
  };
}

/**
 * Um resumo que mostra o que será guardado (R17): a pergunta guardada e o texto, além da pergunta
 * original e do texto ao cliente. Os preparos precisam dele (achado 4 da revisão 1).
 */
function resumoQueMostra(original: string, guardada: string, texto: string): string {
  return `Um cliente perguntou: "${original}". Vou guardar "${guardada}": ${texto}. Vou responder: "${textoParaCliente(original, texto)}". Quer que eu responda assim sempre?`;
}

async function preparar(m: Mundo, e: EntradaGuardarResposta): Promise<Preparo> {
  return preparoOk(await m.c.m.acoes.prepararGuardarResposta(m.ctx, e));
}

async function executar(m: Mundo, acaoId: string, opcao?: "so_desta_vez") {
  return m.c.m.acoes.executarAcao(m.ctx, acaoId, opcao);
}

async function contar(m: Mundo, tabela: "mudancas_config" | "acoes_dono"): Promise<number> {
  return contarComoDono(a, m.c.empresa, `SELECT count(*)::int AS n FROM public.${tabela}`);
}

async function acaoDe(m: Mundo, acaoId: string): Promise<Linha | undefined> {
  const r = await lerComoConta<Linha>(
    a,
    m.c.empresa,
    m.c.conta,
    "SELECT estado, resultado, alvo_id, tipo FROM public.acoes_dono WHERE id = $1",
    [acaoId],
  );
  return r[0];
}

async function respostasDaEmpresa(m: Mundo): Promise<{ id: string; ativa: boolean }[]> {
  return lerComoConta<{ id: string; ativa: boolean }>(
    a,
    m.c.empresa,
    m.c.conta,
    "SELECT id, ativa FROM public.respostas_guardadas ORDER BY criada_em",
  );
}

/** Só as mensagens que a secretária mandou ao cliente (o autor `secretaria`). */
async function enviadasAoCliente(conversa: string, empresa: EmpresaId): Promise<string[]> {
  return (await mensagensDe(a, empresa, conversa))
    .filter((x) => x.autor === "secretaria")
    .map((x) => x.texto);
}

/** Uma mudança de preço, para testar a opção numa ação que não é resposta. */
function precoCorte(m: Mundo, de: number, para: number): EntradaMudanca {
  const itens: ItemMudanca[] = [
    {
      alvo: "servico",
      id: m.c.servico,
      nome: "Corte",
      antes: { precoCentavos: de },
      depois: { precoCentavos: para },
    },
  ];
  return {
    tipo: "mudar_preco",
    itens,
    resumo: "Mudar o preço de Corte.",
    rotulo: "Corte: R$ 55,00",
  };
}

async function preco(m: Mundo): Promise<number> {
  const r = await lerComoConta<{ preco_centavos: number }>(
    a,
    m.c.empresa,
    m.c.conta,
    "SELECT preco_centavos FROM public.servicos WHERE id = $1",
    [m.c.servico],
  );
  return Number(r[0]?.preco_centavos);
}

/** Fecha a janela de 24 horas da conversa do cliente (como dono; o gatilho de transição sai só aqui). */
async function fecharJanela(m: Mundo, conversa: string): Promise<void> {
  await comoDonoAtor(a.dono, m.c.empresa, m.c.conta, async (c) => {
    await c.query("ALTER TABLE public.conversas DISABLE TRIGGER conversas_1_transicao");
    // A abertura e o fim andam juntos (o CHECK `conversas_janela_24h` prende as 24 horas).
    await c.query(
      `UPDATE public.conversas
          SET aberta_em = aberta_em - interval '25 hours',
              janela_fim = janela_fim - interval '25 hours'
        WHERE id = $1`,
      [conversa],
    );
    await c.query("ALTER TABLE public.conversas ENABLE TRIGGER conversas_1_transicao");
  });
}

/**
 * Um `ComEmpresa` que espia cada consulta da transação com ator (a execução). Quando uma consulta casa
 * com `marca`, a transação cai: antes do COMMIT (nada fica) ou depois (só a resposta se perde).
 */
function quedaNaExecucao(
  marca: (texto: string) => boolean,
  momento: "antes" | "depois",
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
        query: <L extends Linha = Linha>(texto: string, valores?: readonly unknown[]) => {
          if (marca(texto)) {
            viu = true;
          }
          return tx.query<L>(texto, valores);
        },
      }) as unknown as Transacao;
    if (momento === "antes") {
      return a.comEmpresa(
        empresaId,
        async (tx) => {
          const r = await fn(espiar(tx));
          if (viu) {
            throw new Error("queda antes do COMMIT");
          }
          return r;
        },
        opcoes,
      );
    }
    const r = await a.comEmpresa(empresaId, (tx) => fn(espiar(tx)), opcoes);
    if (viu) {
      throw new Error("queda depois do COMMIT");
    }
    return r;
  };
}

const MARCA_GRAVACAO = (texto: string): boolean =>
  texto.includes("INSERT INTO public.mudancas_config");
const MARCA_DECISAO = (texto: string): boolean => texto.includes("UPDATE public.perguntas_ao_dono");
const MARCA_FINAL = (texto: string): boolean => texto.includes("alvo_id = $7");

describe("RA-1 preparar e executar: a resposta vai ao cliente e fica guardada", () => {
  it("criar: confirmada, o texto exato, a resposta gravada e a mudança com o resumo próprio", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 1);
    const id = randomUUID();
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(id, PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    const r = await executar(m, p.acaoId);
    expect(r).toMatchObject({
      ok: true,
      estado: "confirmada",
      resultado: "ok",
      texto: TEXTO_ENTREGUE,
    });
    expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toEqual([
      textoParaCliente(PERGUNTA_ORIGINAL, TEXTO_RESPOSTA),
    ]);
    expect(await lerResposta(a, m.c.empresa, id)).toMatchObject({
      pergunta: PERGUNTA_GUARDADA,
      texto: TEXTO_RESPOSTA,
      ativa: true,
    });
    const mud = await lerComoConta<Linha>(
      a,
      m.c.empresa,
      m.c.conta,
      "SELECT id, resumo, tipo FROM public.mudancas_config",
    );
    expect(mud).toHaveLength(1);
    expect(mud[0]).toMatchObject({
      resumo: `Guardei a resposta para "${PERGUNTA_GUARDADA}": ${TEXTO_RESPOSTA}`,
      tipo: "guardar_resposta",
    });
    expect(r).toMatchObject({ alvoId: mud[0]?.id });
    expect(await acaoDe(m, p.acaoId)).toMatchObject({
      estado: "confirmada",
      resultado: "ok",
      alvo_id: mud[0]?.id,
    });
    expect(await lerPergunta(a, m.c.empresa, c.pergunta)).toMatchObject({
      estado: "respondida",
      guardou: true,
      resposta_id: id,
    });
  });

  it("trocar: a resposta antiga muda e o texto ao cliente é o novo", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 2);
    const antiga = await semearResposta(a, m.c.empresa, m.c.conta, {
      pergunta: PERGUNTA_GUARDADA,
      texto: "Não temos.",
    });
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [
          {
            alvo: "resposta",
            id: antiga,
            nome: PERGUNTA_GUARDADA,
            antes: { pergunta: PERGUNTA_GUARDADA, texto: "Não temos." },
            depois: { pergunta: PERGUNTA_GUARDADA, texto: TEXTO_RESPOSTA },
          },
        ],
        TEXTO_RESPOSTA,
      ),
    );
    const r = await executar(m, p.acaoId);
    expect(r).toMatchObject({ ok: true, estado: "confirmada", texto: TEXTO_ENTREGUE });
    expect(await lerResposta(a, m.c.empresa, antiga)).toMatchObject({ texto: TEXTO_RESPOSTA });
    const mud = await lerComoConta<Linha>(
      a,
      m.c.empresa,
      m.c.conta,
      "SELECT resumo FROM public.mudancas_config",
    );
    expect(mud[0]).toMatchObject({
      resumo: `Troquei a resposta para "${PERGUNTA_GUARDADA}": ${TEXTO_RESPOSTA}`,
    });
    expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toHaveLength(1);
  });
});

describe("RA-2 só desta vez e envio sem guardar", () => {
  it("só desta vez: manda, não guarda, sem mudança; o alvo é a pergunta", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 3);
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    const r = await executar(m, p.acaoId, "so_desta_vez");
    expect(r).toMatchObject({
      ok: true,
      estado: "confirmada",
      resultado: "ok",
      texto: TEXTO_SO_DESTA_VEZ,
      alvoId: c.pergunta,
    });
    expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toHaveLength(1);
    expect(await respostasDaEmpresa(m)).toHaveLength(0);
    expect(await contar(m, "mudancas_config")).toBe(0);
    expect(await lerPergunta(a, m.c.empresa, c.pergunta)).toMatchObject({
      estado: "respondida",
      guardou: false,
      resposta_id: null,
      entregue_seq: expect.any(Number),
    });
  });

  it("envio falso com janela aberta: guarda, nada é enviado, texto de guardado sem entrega", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 4);
    const id = randomUUID();
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(id, PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
        false,
      ),
    );
    const r = await executar(m, p.acaoId);
    expect(r).toMatchObject({ ok: true, estado: "confirmada", texto: TEXTO_NAO_ENTREGUE });
    expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toHaveLength(0);
    expect(await lerResposta(a, m.c.empresa, id)).toMatchObject({ ativa: true });
    expect(await lerPergunta(a, m.c.empresa, c.pergunta)).toMatchObject({
      estado: "respondida",
      guardou: true,
      entregue_seq: null,
    });
  });

  it("janela fecha entre preparar e executar: 'sim' guarda e avisa que o cliente não recebeu", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 5);
    const id = randomUUID();
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(id, PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    await fecharJanela(m, c.conversa);
    const r = await executar(m, p.acaoId);
    expect(r).toMatchObject({ ok: true, estado: "confirmada", texto: TEXTO_NAO_ENTREGUE });
    expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toHaveLength(0);
    expect(await lerResposta(a, m.c.empresa, id)).toMatchObject({ ativa: true });
  });

  it("janela fecha entre preparar e executar: 'só desta vez' falha com janela_fechada e a pergunta segue esperando", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 6);
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    await fecharJanela(m, c.conversa);
    const r = await executar(m, p.acaoId, "so_desta_vez");
    expect(r).toMatchObject({
      ok: true,
      estado: "falhou",
      resultado: "janela_fechada",
      texto: TEXTO_JANELA,
    });
    expect(await acaoDe(m, p.acaoId)).toMatchObject({
      estado: "falhou",
      resultado: "janela_fechada",
    });
    expect(await lerPergunta(a, m.c.empresa, c.pergunta)).toMatchObject({ estado: "esperando" });
    expect(await respostasDaEmpresa(m)).toHaveLength(0);
    expect(await contar(m, "mudancas_config")).toBe(0);
    expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toHaveLength(0);
  });
});

describe("RA-3 a opção 'só desta vez' recusada sem consumir a ação", () => {
  it("em ação de preço: opcao_invalida, a ação segue aberta, e o 'sim' depois grava", async () => {
    const m = await mundo();
    const p = await preparoOk(await m.c.m.acoes.prepararMudanca(m.ctx, precoCorte(m, 5000, 5500)));
    expect(await executar(m, p.acaoId, "so_desta_vez")).toEqual({
      ok: false,
      motivo: "opcao_invalida",
    });
    expect(await acaoDe(m, p.acaoId)).toMatchObject({ estado: "aberta" });
    expect(await executar(m, p.acaoId)).toMatchObject({ ok: true, estado: "confirmada" });
    expect(await preco(m)).toBe(5500);
  });

  it("com envio falso: opcao_invalida, a ação segue aberta, e o 'sim' depois guarda", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 7);
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
        false,
      ),
    );
    expect(await executar(m, p.acaoId, "so_desta_vez")).toEqual({
      ok: false,
      motivo: "opcao_invalida",
    });
    expect(await acaoDe(m, p.acaoId)).toMatchObject({ estado: "aberta" });
    expect(await executar(m, p.acaoId)).toMatchObject({
      ok: true,
      estado: "confirmada",
      texto: TEXTO_NAO_ENTREGUE,
    });
  });

  it("com dados ilegíveis: opcao_invalida, a ação segue aberta, e o 'sim' falha com dado_invalido", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 8);
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    const outra = await mundoDono(a);
    await prepararCifra(outra.empresa);
    await comoDonoAtor(a.dono, m.c.empresa, m.c.conta, async (q) => {
      await q.query("ALTER TABLE public.acoes_dono DISABLE TRIGGER acoes_dono_2_transicao");
      await q.query("UPDATE public.acoes_dono SET dados = $2 WHERE id = $1", [
        p.acaoId,
        cifradoDeTeste(outra.empresa, "acoes_dono.dados", '{"tipo":"guardar_resposta"}'),
      ]);
      await q.query("ALTER TABLE public.acoes_dono ENABLE TRIGGER acoes_dono_2_transicao");
    });
    expect(await executar(m, p.acaoId, "so_desta_vez")).toEqual({
      ok: false,
      motivo: "opcao_invalida",
    });
    expect(await acaoDe(m, p.acaoId)).toMatchObject({ estado: "aberta" });
    expect(await executar(m, p.acaoId)).toMatchObject({
      ok: true,
      estado: "falhou",
      resultado: "dado_invalido",
    });
  });

  it("valor desconhecido: opcao_invalida, a ação segue aberta, e o 'sim' depois grava", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 9);
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    expect(await executar(m, p.acaoId, "outra_coisa" as never)).toEqual({
      ok: false,
      motivo: "opcao_invalida",
    });
    expect(await acaoDe(m, p.acaoId)).toMatchObject({ estado: "aberta" });
    expect(await executar(m, p.acaoId)).toMatchObject({ ok: true, estado: "confirmada" });
  });
});

describe("RA-4 a opção em ação que não está aberta segue o caminho de sempre", () => {
  it("vencida: vencida, e nada gravado", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 10);
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    await envelhecerAcao(a, m.c.empresa, m.c.conta, p.acaoId, 16);
    expect(await executar(m, p.acaoId, "so_desta_vez")).toEqual({ ok: false, motivo: "vencida" });
    expect(await respostasDaEmpresa(m)).toHaveLength(0);
    expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toHaveLength(0);
  });

  it("já executada: nao_esta_aberta, e a mensagem não sai de novo", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 11);
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    expect(await executar(m, p.acaoId)).toMatchObject({ ok: true, estado: "confirmada" });
    expect(await executar(m, p.acaoId, "so_desta_vez")).toEqual({
      ok: false,
      motivo: "nao_esta_aberta",
    });
    expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toHaveLength(1);
  });

  it("inexistente: nao_encontrada", async () => {
    const m = await mundo();
    expect(await executar(m, randomUUID(), "so_desta_vez")).toEqual({
      ok: false,
      motivo: "nao_encontrada",
    });
  });

  it("de outra conta da empresa: nao_encontrada, e a ação segue aberta", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 12);
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    const outraConta = await semearConta(a, m.c.empresa);
    const mundoOutra = { ...m.c, conta: outraConta } as CenaDono;
    const conversaOutra = await abrirConversaDono(mundoOutra, { conta: outraConta });
    const ctxOutra = await vezDono(mundoOutra, conversaOutra);
    expect(await m.c.m.acoes.executarAcao(ctxOutra, p.acaoId, "so_desta_vez")).toEqual({
      ok: false,
      motivo: "nao_encontrada",
    });
    expect(await acaoDe(m, p.acaoId)).toMatchObject({ estado: "aberta" });
  });
});

describe("RA-5 preparar recusa o que não pode ir adiante", () => {
  it("pergunta de outra empresa: alvo_nao_encontrado (o código que o modelo recebe é nao_encontrado)", async () => {
    const m = await mundo();
    const outra = await mundoDono(a);
    const conversaOutra = await inserirConversaDireta(a, outra.empresa, {
      telefone: telefoneReal(13),
    });
    const perguntaOutra = await semearPergunta(
      a,
      { empresa: outra.empresa, id: conversaOutra },
      "Pergunta alheia?",
    );
    const r = await m.c.m.acoes.prepararGuardarResposta(
      m.ctx,
      entrada(
        PERGUNTA_ORIGINAL,
        perguntaOutra,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    expect(r).toEqual({ ok: false, motivo: "alvo_nao_encontrado" });
  });

  it("pergunta já decidida: alvo_ja_decidido, e nada é preparado", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 14);
    await respostasDe(a).dispensarPergunta(m.c.empresa, c.pergunta, m.c.conta);
    const r = await m.c.m.acoes.prepararGuardarResposta(
      m.ctx,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    expect(r).toEqual({ ok: false, motivo: "alvo_ja_decidido" });
    expect(await contar(m, "acoes_dono")).toBe(0);
  });

  it("resumo sem o texto exato, com envio: dado_invalido", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 15);
    const e = entrada(
      PERGUNTA_ORIGINAL,
      c.pergunta,
      [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
      TEXTO_RESPOSTA,
    );
    const r = await m.c.m.acoes.prepararGuardarResposta(m.ctx, {
      ...e,
      resumo: "Vou responder sim.",
    });
    expect(r).toEqual({ ok: false, motivo: "dado_invalido" });
  });

  it("itens de outro tipo (um preço): dado_invalido", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 16);
    const r = await m.c.m.acoes.prepararGuardarResposta(
      m.ctx,
      entrada(PERGUNTA_ORIGINAL, c.pergunta, precoCorte(m, 5000, 5500).itens, TEXTO_RESPOSTA),
    );
    expect(r).toEqual({ ok: false, motivo: "dado_invalido" });
  });

  it("prepararMudanca com guardar_resposta: dado_invalido", async () => {
    const m = await mundo();
    const r = await m.c.m.acoes.prepararMudanca(m.ctx, {
      tipo: "guardar_resposta",
      itens: [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
      resumo: "Guardar a resposta.",
      rotulo: PERGUNTA_GUARDADA,
    });
    expect(r).toEqual({ ok: false, motivo: "dado_invalido" });
  });

  it("pergunta que não decifra: dado_invalido", async () => {
    const m = await mundo();
    const conversa = await inserirConversaDireta(a, m.c.empresa, { telefone: telefoneReal(18) });
    const outra = await mundoDono(a);
    await prepararCifra(outra.empresa);
    const id = await comoDonoAtor(a.dono, m.c.empresa, ATOR_SECRETARIA, async (q) => {
      const { rows } = await q.query<{ id: string }>(
        `INSERT INTO public.perguntas_ao_dono (empresa_id, conversa_id, telefone_indice, pergunta)
         SELECT $1, c.id, c.telefone_indice, $3
           FROM public.conversas c WHERE c.empresa_id = $1 AND c.id = $2
         RETURNING id`,
        [
          m.c.empresa,
          conversa,
          cifradoDeTeste(outra.empresa, "perguntas_ao_dono.pergunta", "Ilegível?"),
        ],
      );
      return String(rows[0]?.id);
    });
    const r = await m.c.m.acoes.prepararGuardarResposta(
      m.ctx,
      entrada(
        PERGUNTA_ORIGINAL,
        id,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    expect(r).toEqual({ ok: false, motivo: "dado_invalido" });
  });
});

describe("RA-6 a pergunta muda de estado depois do preparo", () => {
  it("painel respondeu antes do 'sim': ja_decidido, uma mensagem só, nada guardado pela conversa", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 19);
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    const doPainel = await respostasDe(a).responderPeloPainel({
      empresaId: m.c.empresa,
      conta: m.c.conta,
      perguntaId: c.pergunta,
      texto: "Sim, temos.",
      perguntaGuardada: PERGUNTA_GUARDADA,
      modo: "guardar",
      substitui: null,
    });
    expect(doPainel.ok).toBe(true);
    const r = await executar(m, p.acaoId);
    expect(r).toMatchObject({
      ok: true,
      estado: "falhou",
      resultado: "ja_decidido",
      texto: TEXTO_JA_DECIDIDO,
    });
    expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toHaveLength(1);
    expect(await respostasDaEmpresa(m)).toHaveLength(1);
    expect(await contar(m, "mudancas_config")).toBe(0);
  });

  it("dispensou antes do 'sim': ja_decidido, nada enviado e nada guardado", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 20);
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    await respostasDe(a).dispensarPergunta(m.c.empresa, c.pergunta, m.c.conta);
    const r = await executar(m, p.acaoId, "so_desta_vez");
    expect(r).toMatchObject({
      ok: true,
      estado: "falhou",
      resultado: "ja_decidido",
      texto: TEXTO_JA_DECIDIDO,
    });
    expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toHaveLength(0);
    expect(await respostasDaEmpresa(m)).toHaveLength(0);
    expect(await contar(m, "mudancas_config")).toBe(0);
  });

  it("lista cheia: lista_cheia, nada enviado, a pergunta segue esperando", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 21);
    await encherAte(a, m.c.empresa, m.c.conta, 4000);
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    const r = await executar(m, p.acaoId);
    expect(r).toMatchObject({
      ok: true,
      estado: "falhou",
      resultado: "lista_cheia",
      texto: TEXTO_LISTA_CHEIA,
    });
    expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toHaveLength(0);
    expect(await lerPergunta(a, m.c.empresa, c.pergunta)).toMatchObject({ estado: "esperando" });
    expect(await contar(m, "mudancas_config")).toBe(0);
  });

  it("troca com texto antigo diferente: ja_alterado, nada enviado", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 22);
    const id = await semearResposta(a, m.c.empresa, m.c.conta, {
      pergunta: PERGUNTA_GUARDADA,
      texto: "Mudou por outro caminho.",
    });
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [
          {
            alvo: "resposta",
            id,
            nome: PERGUNTA_GUARDADA,
            antes: { pergunta: PERGUNTA_GUARDADA, texto: "Texto que o dono leu." },
            depois: { pergunta: PERGUNTA_GUARDADA, texto: TEXTO_RESPOSTA },
          },
        ],
        TEXTO_RESPOSTA,
      ),
    );
    const r = await executar(m, p.acaoId);
    expect(r).toMatchObject({ ok: true, estado: "falhou", resultado: "ja_alterado" });
    expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toHaveLength(0);
    expect(await lerResposta(a, m.c.empresa, id)).toMatchObject({
      texto: "Mudou por outro caminho.",
    });
  });
});

describe("RA-7 duas decisões ao mesmo tempo sobre a mesma ação ou pergunta", () => {
  it("'sim' e 'só desta vez' ao mesmo tempo: um efeito só, uma mensagem só", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 23);
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    const [x, y] = await Promise.all([
      executar(m, p.acaoId),
      executar(m, p.acaoId, "so_desta_vez"),
    ]);
    const efeitos = [x, y].filter((r) => r.ok && r.estado === "confirmada");
    expect(efeitos).toHaveLength(1);
    expect([x, y]).toContainEqual({ ok: false, motivo: "nao_esta_aberta" });
    expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toHaveLength(1);
  });

  it("'sim' e painel ao mesmo tempo: uma mensagem, uma resposta no máximo", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 24);
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    const [sim, painel] = await Promise.all([
      executar(m, p.acaoId),
      respostasDe(a).responderPeloPainel({
        empresaId: m.c.empresa,
        conta: m.c.conta,
        perguntaId: c.pergunta,
        texto: "Sim, temos.",
        perguntaGuardada: PERGUNTA_GUARDADA,
        modo: "guardar",
        substitui: null,
      }),
    ]);
    const simConfirmou = sim.ok && sim.estado === "confirmada";
    // Quem chega depois perde: um dos dois grava, o outro vira `ja_decidido` (sem efeito).
    expect(Number(simConfirmou) + Number(painel.ok)).toBe(1);
    expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toHaveLength(1);
    expect(await respostasDaEmpresa(m)).toHaveLength(1);
  });
});

describe("RA-8 queda da conexão na execução", () => {
  it("queda depois do COMMIT, guardada e entregue: 'feito' com o texto certo", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 25);
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    const quebrado = criarModoDonoAcoes({
      comEmpresa: quedaNaExecucao(MARCA_FINAL, "depois"),
      cofre: obterCofre(),
    });
    const r = await quebrado.executarAcao(m.ctx, p.acaoId);
    expect(r).toMatchObject({
      ok: true,
      estado: "confirmada",
      resultado: "ok",
      texto: TEXTO_ENTREGUE,
    });
    expect(await contar(m, "mudancas_config")).toBe(1);
    expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toHaveLength(1);
  });

  it("queda depois do COMMIT, guardada e não entregue: 'feito' com o texto de não entregue", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 26);
    await fecharJanela(m, c.conversa);
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    const quebrado = criarModoDonoAcoes({
      comEmpresa: quedaNaExecucao(MARCA_FINAL, "depois"),
      cofre: obterCofre(),
    });
    const r = await quebrado.executarAcao(m.ctx, p.acaoId);
    expect(r).toMatchObject({ ok: true, estado: "confirmada", texto: TEXTO_NAO_ENTREGUE });
    expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toHaveLength(0);
  });

  it("queda depois do COMMIT, só desta vez: 'feito' com o texto de só desta vez", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 27);
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    const quebrado = criarModoDonoAcoes({
      comEmpresa: quedaNaExecucao(MARCA_FINAL, "depois"),
      cofre: obterCofre(),
    });
    const r = await quebrado.executarAcao(m.ctx, p.acaoId, "so_desta_vez");
    expect(r).toMatchObject({
      ok: true,
      estado: "confirmada",
      texto: TEXTO_SO_DESTA_VEZ,
      alvoId: c.pergunta,
    });
    expect(await contar(m, "mudancas_config")).toBe(0);
  });

  it("queda antes do COMMIT, guardada: interrompida e nada gravado", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 28);
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    const quebrado = criarModoDonoAcoes({
      comEmpresa: quedaNaExecucao(MARCA_GRAVACAO, "antes"),
      cofre: obterCofre(),
    });
    const r = await quebrado.executarAcao(m.ctx, p.acaoId);
    expect(r).toMatchObject({ ok: true, estado: "interrompida", texto: TEXTO_ACAO_INTERROMPIDA });
    expect(await acaoDe(m, p.acaoId)).toMatchObject({ estado: "interrompida" });
    expect(await respostasDaEmpresa(m)).toHaveLength(0);
    expect(await contar(m, "mudancas_config")).toBe(0);
    expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toHaveLength(0);
    expect(await lerPergunta(a, m.c.empresa, c.pergunta)).toMatchObject({ estado: "esperando" });
  });

  it("queda antes do COMMIT, só desta vez: interrompida e a pergunta segue esperando", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 29);
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    const quebrado = criarModoDonoAcoes({
      comEmpresa: quedaNaExecucao(MARCA_DECISAO, "antes"),
      cofre: obterCofre(),
    });
    const r = await quebrado.executarAcao(m.ctx, p.acaoId, "so_desta_vez");
    expect(r).toMatchObject({ ok: true, estado: "interrompida", texto: TEXTO_ACAO_INTERROMPIDA });
    expect(await acaoDe(m, p.acaoId)).toMatchObject({ estado: "interrompida" });
    expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toHaveLength(0);
    expect(await lerPergunta(a, m.c.empresa, c.pergunta)).toMatchObject({ estado: "esperando" });
  });
});

describe("RA-9 desfazer e a varredura LGPD", () => {
  it("desfazer a mudança de uma resposta criada pela conversa: desativa; a mensagem ao cliente continua lá", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 30);
    const id = randomUUID();
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(id, PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    const r = await executar(m, p.acaoId);
    if (!r.ok || r.alvoId === null) {
      throw new Error("a execução devia ter gravado");
    }
    const desfeita = await criarMudancasConfig({ comEmpresa: a.comEmpresa }).desfazer(
      m.c.empresa,
      m.c.conta,
      r.alvoId,
    );
    expect(desfeita).toMatchObject({ ok: true });
    expect(await lerResposta(a, m.c.empresa, id)).toMatchObject({ ativa: false });
    expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toHaveLength(1);
  });

  it("varredura: a pergunta original não aparece em claro em nenhuma coluna de texto, json ou bytea; a guardada aparece (controle)", async () => {
    const m = await mundo();
    const palavra = "Jabuticabeira";
    const original = `Vocês têm ${palavra} no quintal?`;
    const conversa = await inserirConversaDireta(a, m.c.empresa, { telefone: telefoneReal(31) });
    const pergunta = await semearPergunta(a, { empresa: m.c.empresa, id: conversa }, original);
    const p = await preparar(m, {
      ...entrada(
        original,
        pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
      resumo: resumoQueMostra(original, PERGUNTA_GUARDADA, TEXTO_RESPOSTA),
    });
    expect(await executar(m, p.acaoId)).toMatchObject({ ok: true, estado: "confirmada" });

    const achados = await comoDonoAtor(a.dono, m.c.empresa, ATOR_SECRETARIA, async (q) => {
      const { rows: colunas } = await q.query<{
        table_schema: string;
        table_name: string;
        column_name: string;
        data_type: string;
      }>(
        `SELECT table_schema, table_name, column_name, data_type
           FROM information_schema.columns
          WHERE table_schema IN ('public', 'plataforma')
            AND data_type IN ('text', 'character varying', 'json', 'jsonb', 'bytea')`,
      );
      const hits: string[] = [];
      for (const col of colunas) {
        const alvo = `"${col.table_schema}"."${col.table_name}"."${col.column_name}"`;
        const onde =
          col.data_type === "bytea"
            ? `position(convert_to($1::text, 'UTF8') in ${alvo}) > 0`
            : `position($1::text in ${alvo}::text) > 0`;
        for (const termo of [palavra, PERGUNTA_GUARDADA]) {
          const { rows } = await q.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM "${col.table_schema}"."${col.table_name}" WHERE ${onde}`,
            [termo],
          );
          if ((rows[0]?.n ?? 0) > 0) {
            hits.push(`${termo} em ${alvo}`);
          }
        }
      }
      return hits;
    });
    // Controle: a varredura acha a pergunta guardada (em claro, na tabela de respostas).
    expect(
      achados.some((h) => h.startsWith(`${PERGUNTA_GUARDADA} em "public"."respostas_guardadas"`)),
    ).toBe(true);
    expect(achados.filter((h) => h.startsWith(`${palavra} em `))).toEqual([]);
  });
});

describe("RA-10 carga: sim do dono, painel e turno do cliente na mesma hora", () => {
  it("50 voltas: nenhum erro, nenhum 40P01, e cada operação termina no próprio resultado", async () => {
    const m = await mundo();
    const voltas: {
      readonly conversa: string;
      readonly original: string;
      readonly painel: string;
    }[] = [];
    for (let i = 0; i < 50; i++) {
      const c = await clienteComPergunta(m, 100 + i, `P${i}?`);
      const painel = await semearPergunta(a, { empresa: m.c.empresa, id: c.conversa }, `Q${i}?`);
      voltas.push({ conversa: c.conversa, original: c.pergunta, painel });
    }
    let falhas = 0;
    for (const [i, v] of voltas.entries()) {
      // A ação é preparada aqui: cada preparo descarta a `aberta` anterior da conversa do dono.
      const acao = await preparar(
        m,
        entrada(`P${i}?`, v.original, [criar(randomUUID(), `P${i}?`, `T${i}.`)], `T${i}.`),
      );
      const vez = await pegarVezDe(a, m.c.empresa, v.conversa);
      const [sim, pelaPainel, nova] = await Promise.all([
        executar(m, acao.acaoId),
        respostasDe(a).responderPeloPainel({
          empresaId: m.c.empresa,
          conta: m.c.conta,
          perguntaId: v.painel,
          texto: `Resposta ${i}.`,
          perguntaGuardada: `Q${i}?`,
          modo: "guardar",
          substitui: null,
        }),
        respostasDe(a).criarPergunta(vez, `Nova ${i}?`),
      ]);
      if (!(sim.ok && sim.estado === "confirmada") || !pelaPainel.ok || nova !== "criada") {
        falhas += 1;
      }
    }
    expect(falhas).toBe(0);
  }, 180_000);
});

describe("RA-11 a mensagem cita a pergunta original, não a guardada", () => {
  it("pergunta original diferente da guardada: a mensagem usa a original e a resposta guarda a guardada", async () => {
    const m = await mundo();
    const original = "Vocês têm Jabuticabeira no quintal?";
    const conversa = await inserirConversaDireta(a, m.c.empresa, { telefone: telefoneReal(41) });
    const pergunta = await semearPergunta(a, { empresa: m.c.empresa, id: conversa }, original);
    const p = await preparar(m, {
      ...entrada(
        original,
        pergunta,
        [criar(randomUUID(), "Tem quintal?", "Temos quintal.")],
        "Temos quintal.",
      ),
      resumo: resumoQueMostra(original, "Tem quintal?", "Temos quintal."),
    });
    expect(await executar(m, p.acaoId)).toMatchObject({ ok: true, estado: "confirmada" });
    expect(await enviadasAoCliente(conversa, m.c.empresa)).toEqual([
      textoParaCliente(original, "Temos quintal."),
    ]);
    expect(await respostasDaEmpresa(m)).toHaveLength(1);
    expect(
      await lerResposta(a, m.c.empresa, (await respostasDaEmpresa(m))[0]?.id ?? ""),
    ).toMatchObject({ pergunta: "Tem quintal?" });
  });
});

describe("RA-12 entrada do preparo: as recusas de forma", () => {
  it.each([
    ["enviar que não é boolean", { enviar: "sim" as never }],
    ["rotulo de 201 letras", { rotulo: "a".repeat(201) }],
    ["resumo em branco", { resumo: "   " }],
  ])("%s: dado_invalido", async (_nome, sobre) => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 42);
    const e = entrada(
      PERGUNTA_ORIGINAL,
      c.pergunta,
      [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
      TEXTO_RESPOSTA,
    );
    expect(await m.c.m.acoes.prepararGuardarResposta(m.ctx, { ...e, ...sobre })).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(await contar(m, "acoes_dono")).toBe(0);
  });

  it("resumo em branco com envio falso: dado_invalido (a conferência do texto só vale com envio)", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 47);
    const e = entrada(
      PERGUNTA_ORIGINAL,
      c.pergunta,
      [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
      TEXTO_RESPOSTA,
      false,
    );
    expect(await m.c.m.acoes.prepararGuardarResposta(m.ctx, { ...e, resumo: "   " })).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
  });

  it("rotulo de 200 letras passa", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 43);
    const e = entrada(
      PERGUNTA_ORIGINAL,
      c.pergunta,
      [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
      TEXTO_RESPOSTA,
    );
    const r = await m.c.m.acoes.prepararGuardarResposta(m.ctx, { ...e, rotulo: "a".repeat(200) });
    expect(r.ok).toBe(true);
  });

  it("com envio falso, o resumo não precisa ter o texto ao cliente: prepara e guarda sem enviar", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 44);
    const e = entrada(
      PERGUNTA_ORIGINAL,
      c.pergunta,
      [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
      TEXTO_RESPOSTA,
      false,
    );
    const p = await preparar(m, {
      ...e,
      resumo: `Guardar a resposta, sem enviar agora: "${PERGUNTA_GUARDADA}": ${TEXTO_RESPOSTA}.`,
    });
    expect(await executar(m, p.acaoId)).toMatchObject({
      ok: true,
      estado: "confirmada",
      texto: TEXTO_NAO_ENTREGUE,
    });
    expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toHaveLength(0);
  });
});

describe("RA-12b o resumo mostra a pergunta guardada e o texto, sempre (achado 4 da revisão 1)", () => {
  const ORIGINAL = "Vocês têm Jabuticabeira?";
  const GUARDADA = "Tem estacionamento?";
  const TEXTO = "Temos quintal.";

  it.each([
    [
      "com envio, sem a pergunta guardada",
      true,
      `Um cliente perguntou: "${ORIGINAL}". Vou responder: "${textoParaCliente(ORIGINAL, TEXTO)}".`,
    ],
    [
      "sem envio, sem a pergunta guardada",
      false,
      `Guardar a resposta, sem enviar agora. Texto: "${TEXTO}".`,
    ],
    ["sem envio, sem o texto guardado", false, `Guardar "${GUARDADA}", sem enviar agora.`],
  ])("%s: dado_invalido e nada na fila", async (_nome, enviar, resumo) => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 48, ORIGINAL);
    const e = entrada(ORIGINAL, c.pergunta, [criar(randomUUID(), GUARDADA, TEXTO)], TEXTO, enviar);
    expect(await m.c.m.acoes.prepararGuardarResposta(m.ctx, { ...e, resumo })).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(await contar(m, "acoes_dono")).toBe(0);
  });

  it("o resumo com a pergunta guardada e o texto passa, sem envio", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 49, ORIGINAL);
    const e = entrada(ORIGINAL, c.pergunta, [criar(randomUUID(), GUARDADA, TEXTO)], TEXTO, false);
    const r = await m.c.m.acoes.prepararGuardarResposta(m.ctx, {
      ...e,
      resumo: `Guardar "${GUARDADA}": ${TEXTO}. Sem enviar agora.`,
    });
    expect(r).toMatchObject({ ok: true });
  });

  // R17 com envio: o resumo traz a pergunta guardada e o texto, mas não a frase que o cliente vai
  // receber. Sem a conferência do texto ao cliente, este caso passaria (achado 3 da revisão 2).
  const RESUMO_SEM_TEXTO_AO_CLIENTE = `Guardar "${GUARDADA}": ${TEXTO}. Quer que eu responda assim sempre?`;

  it("com envio, o resumo sem o texto ao cliente: dado_invalido e nada na fila", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 50, ORIGINAL);
    const e = entrada(ORIGINAL, c.pergunta, [criar(randomUUID(), GUARDADA, TEXTO)], TEXTO, true);
    expect(
      await m.c.m.acoes.prepararGuardarResposta(m.ctx, {
        ...e,
        resumo: RESUMO_SEM_TEXTO_AO_CLIENTE,
      }),
    ).toEqual({ ok: false, motivo: "dado_invalido" });
    expect(await contar(m, "acoes_dono")).toBe(0);
  });

  it("sem envio, o mesmo resumo (sem o texto ao cliente) passa", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 51, ORIGINAL);
    const e = entrada(ORIGINAL, c.pergunta, [criar(randomUUID(), GUARDADA, TEXTO)], TEXTO, false);
    const r = await m.c.m.acoes.prepararGuardarResposta(m.ctx, {
      ...e,
      resumo: RESUMO_SEM_TEXTO_AO_CLIENTE,
    });
    expect(r).toMatchObject({ ok: true });
  });
});

describe("RA-13 forma errada nos dados guardados: a ação não passa do 'sim'", () => {
  /** Troca o JSON da ação por outro, cifrado com a chave da própria empresa (decifra, mas tem outra forma). */
  async function trocarDados(m: Mundo, acaoId: string, json: string): Promise<void> {
    await comoDonoAtor(a.dono, m.c.empresa, m.c.conta, async (q) => {
      await q.query("ALTER TABLE public.acoes_dono DISABLE TRIGGER acoes_dono_2_transicao");
      await q.query("UPDATE public.acoes_dono SET dados = $2 WHERE id = $1", [
        acaoId,
        cifradoDeTeste(m.c.empresa, "acoes_dono.dados", json),
      ]);
      await q.query("ALTER TABLE public.acoes_dono ENABLE TRIGGER acoes_dono_2_transicao");
    });
  }

  function dadosGuardar(perguntaId: string, sobre: Record<string, unknown>): string {
    return JSON.stringify({
      tipo: "guardar_resposta",
      perguntaId,
      textoAoCliente: textoParaCliente(PERGUNTA_ORIGINAL, TEXTO_RESPOSTA),
      enviar: true,
      itens: [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
      rotulo: PERGUNTA_GUARDADA,
      ...sobre,
    });
  }

  it.each([
    ["texto vazio", { textoAoCliente: "" }],
    ["texto de 4.001 letras", { textoAoCliente: "a".repeat(4001) }],
    ["enviar que não é boolean", { enviar: "sim" }],
    ["pergunta que não é um id", { perguntaId: "nao-e-id" }],
    ["itens vazios", { itens: [] }],
  ])(
    "%s: opcao_invalida, a ação segue aberta, e o 'sim' falha com dado_invalido",
    async (_nome, sobre) => {
      const m = await mundo();
      const c = await clienteComPergunta(m, 45);
      const p = await preparar(
        m,
        entrada(
          PERGUNTA_ORIGINAL,
          c.pergunta,
          [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
          TEXTO_RESPOSTA,
        ),
      );
      await trocarDados(m, p.acaoId, dadosGuardar(c.pergunta, sobre));
      expect(await executar(m, p.acaoId, "so_desta_vez")).toEqual({
        ok: false,
        motivo: "opcao_invalida",
      });
      expect(await acaoDe(m, p.acaoId)).toMatchObject({ estado: "aberta" });
      expect(await executar(m, p.acaoId)).toMatchObject({
        ok: true,
        estado: "falhou",
        resultado: "dado_invalido",
      });
      expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toHaveLength(0);
      expect(await respostasDaEmpresa(m)).toHaveLength(0);
    },
  );

  it("texto de exatamente 4.000 letras é aceito e vai ao cliente", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 46);
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    const quatroMil = "a".repeat(4000);
    await trocarDados(m, p.acaoId, dadosGuardar(c.pergunta, { textoAoCliente: quatroMil }));
    expect(await executar(m, p.acaoId, "so_desta_vez")).toMatchObject({
      ok: true,
      estado: "confirmada",
      texto: TEXTO_SO_DESTA_VEZ,
    });
    expect(await enviadasAoCliente(c.conversa, m.c.empresa)).toEqual([quatroMil]);
  });
});

describe("RA-8b queda com a resposta gravada: 'feito' só com a leitura da pergunta; recusa gravada não vira 'interrompida' (achado 3g)", () => {
  it("queda depois do COMMIT e a pergunta não se lê de volta: interrompida, nunca 'feito'", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 41);
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    const quebrado = criarModoDonoAcoes({
      comEmpresa: quedaDepoisDoCommit("confirmada", true),
      cofre: obterCofre(),
    });
    const r = await quebrado.executarAcao(m.ctx, p.acaoId);
    expect(r).toMatchObject({ ok: true, estado: "interrompida", texto: TEXTO_ACAO_INTERROMPIDA });
  });

  it("recusa gravada (janela fechada, só desta vez) e depois queda: o motivo gravado, não 'interrompida'", async () => {
    const m = await mundo();
    const c = await clienteComPergunta(m, 42);
    await fecharJanela(m, c.conversa);
    const p = await preparar(
      m,
      entrada(
        PERGUNTA_ORIGINAL,
        c.pergunta,
        [criar(randomUUID(), PERGUNTA_GUARDADA, TEXTO_RESPOSTA)],
        TEXTO_RESPOSTA,
      ),
    );
    const quebrado = criarModoDonoAcoes({
      comEmpresa: quedaDepoisDoCommit("falhou"),
      cofre: obterCofre(),
    });
    const r = await quebrado.executarAcao(m.ctx, p.acaoId, "so_desta_vez");
    expect(r).toMatchObject({ ok: true, estado: "falhou", resultado: "janela_fechada" });
    expect(await acaoDe(m, p.acaoId)).toMatchObject({
      estado: "falhou",
      resultado: "janela_fechada",
    });
    expect(await contar(m, "mudancas_config")).toBe(0);
  });
});

/**
 * Queda logo depois do COMMIT da transação com o `estado` dado na ação (parâmetro 5 do UPDATE de
 * `gravarEstadoFinal`). Com `lerPerguntaQuebrada`, a leitura da pergunta também falha depois da queda.
 */
function quedaDepoisDoCommit(
  estado: "confirmada" | "falhou",
  lerPerguntaQuebrada = false,
): ComEmpresa {
  let caiu = false;
  return async <T>(
    empresaId: EmpresaId,
    fn: (tx: Transacao) => Promise<T>,
    opcoes?: OpcoesComEmpresa,
  ): Promise<T> => {
    let viu = false;
    const espiar = (tx: Transacao): Transacao =>
      ({
        query: <L extends Linha = Linha>(texto: string, valores?: readonly unknown[]) => {
          if (caiu && lerPerguntaQuebrada && texto.includes("public.perguntas_ao_dono")) {
            return Promise.reject(new Error("leitura da pergunta quebrada"));
          }
          if (
            opcoes?.atorId !== undefined &&
            texto.includes("UPDATE public.acoes_dono SET estado = $5") &&
            valores?.[4] === estado
          ) {
            viu = true;
          }
          return tx.query<L>(texto, valores);
        },
      }) as unknown as Transacao;
    const r = await a.comEmpresa(empresaId, (tx) => fn(espiar(tx)), opcoes);
    if (viu) {
      caiu = true;
      throw new Error("queda depois do COMMIT");
    }
    return r;
  };
}
