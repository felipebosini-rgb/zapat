import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mudarPeloPainel, responderPeloPainel } from "../src/db/respostas.ts";
import { ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { textoParaCliente } from "../src/dominio/respostas.ts";
import { postarLogado } from "./ajudantes/acesso.ts";
import { comoDonoAtor } from "./ajudantes/agenda.ts";
import { comoDono } from "./ajudantes/banco.ts";
import { encherAte, mensagensDe, semearPergunta, semearResposta } from "./ajudantes/respostas.ts";
import { abrirConversa, deslocarJanela, telefoneTeste } from "./ajudantes/secretaria.ts";
import {
  type AmbienteSecretariaWeb,
  abrirAmbienteSecretariaWeb,
  criarFuncionarioA,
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
import { obter, postarForm, type ServidorDeTeste } from "./ajudantes/web.ts";

// O retorno `ja_alterado` só acontece numa corrida entre a leitura e a gravação. O teste o provoca
// pelo `responderPeloPainel` (os outros usos passam direto, como antes).
vi.mock("../src/db/respostas.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/db/respostas.ts")>();
  return { ...real, responderPeloPainel: vi.fn(real.responderPeloPainel) };
});

/**
 * Perguntas e respostas no painel (fatia 2.1c-3, PR B, etapa 3): papéis, CSRF, empresa B, o que o
 * cliente recebe, as recusas antes de gravar, trocar com versão, editar, desativar e reativar, e as
 * contagens e avisos no início e em Avisos.
 */

let w: AmbienteSecretariaWeb;
let mundo: MundoWeb;
let empA: EmpresaId;

const URL_R = "/painel/secretaria/respostas";
const FRASE_VALOR =
  "Isso tem um número ou uma palavra que parece preço. Preço fica na tabela de serviços, porque escrito em dois lugares ele fica velho em um deles. Escreva a resposta sem ele.";
const FRASE_CONTATO =
  "Não guardo telefone, documento nem e-mail numa resposta. Se for o contato do negócio, coloque nas informações do negócio.";
const LISTA_CHEIA =
  "A lista de respostas está cheia (4.000 letras). Desative uma antes de guardar outra. Nada foi enviado.";
const JA_DECIDIDA = "Essa pergunta já foi respondida ou dispensada. Nada foi enviado de novo.";
const MUDOU = "Essa resposta mudou enquanto você escrevia. Confira e tente de novo.";
const SO_DESTA_VEZ_SEM_JANELA =
  "Não deu para enviar: já passaram 24 horas da última mensagem do cliente. A pergunta continua na lista.";
const PERGUNTA = "Tem estacionamento?";
const RESPOSTA = "Temos estacionamento na rua de trás.";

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

let sequencia = 0;

/** Uma pergunta do cliente esperando, numa conversa do simulador (janela aberta, salvo `janela: false`). */
async function perguntaDoCliente(
  texto: string,
  o: { readonly janela?: boolean } = {},
): Promise<{ readonly id: string; readonly conversaId: string }> {
  sequencia += 1;
  const conversa = await abrirConversa(w.s, empA, { telefone: telefoneTeste(200 + sequencia) });
  if (o.janela === false) {
    await deslocarJanela(w.db, empA, conversa.id, 25);
  }
  const id = await semearPergunta(w.db, { empresa: empA, id: conversa.id }, texto);
  return { id, conversaId: conversa.id };
}

async function respostaSemeada(pergunta: string, texto: string, ativa = true): Promise<string> {
  return semearResposta(w.db, empA, mundo.contaDonoA, { pergunta, texto, ativa });
}

/** Tudo o que estas telas gravam, para comparar antes e depois (nada pode mudar nos erros). */
const fotoDoBanco = () =>
  comoDono(w.db.dono, empA, async (c) =>
    JSON.stringify([
      (
        await c.query(
          "SELECT id, pergunta, texto, ativa FROM public.respostas_guardadas ORDER BY id",
        )
      ).rows,
      (
        await c.query(
          "SELECT id, estado, guardou, entregue_seq FROM public.perguntas_ao_dono ORDER BY id",
        )
      ).rows,
    ]),
  );

const estadoDaPergunta = (id: string) =>
  comoDono(w.db.dono, empA, async (c) => {
    const { rows } = await c.query<{ estado: string; guardou: boolean | null; entregue: boolean }>(
      "SELECT estado, guardou, entregue_seq IS NOT NULL AS entregue FROM public.perguntas_ao_dono WHERE id = $1",
      [id],
    );
    return rows[0];
  });

const respostasDoBanco = () =>
  comoDono(w.db.dono, empA, async (c) => {
    const { rows } = await c.query<{ pergunta: string; texto: string; ativa: boolean }>(
      "SELECT pergunta, texto, ativa FROM public.respostas_guardadas ORDER BY criada_em, id",
    );
    return rows;
  });

const ultimaMensagemDa = async (conversaId: string): Promise<string | undefined> =>
  (await mensagensDe(w.db, empA, conversaId)).at(-1)?.texto;

/** O valor de `substitui` (ou do campo `versao`) de uma resposta, como a tela o mostra agora. */
function versaoNaTela(html: string, nome: "substitui" | "versao"): string {
  const m =
    nome === "versao"
      ? /name="versao" value="([^"]+)"/.exec(html)
      : /<option value="([0-9a-f-]{36}\.[0-9a-f]{12})"/.exec(html);
  return m?.[1] ?? "";
}

describe("papéis e CSRF", () => {
  it("dono e administrador atuando veem a lista; o funcionário recebe 403 em todas as rotas", async () => {
    const pergunta = await perguntaDoCliente(PERGUNTA);
    const resposta = await respostaSemeada("Aceita cartão?", "Aceitamos.");
    const dono = await entrarComo(w, EMAIL_DONO_A);
    expect((await obter(dono, URL_R)).statusCode).toBe(200);
    const { s: admin } = await entrarComoAdminAtuando(w, empA);
    expect((await obter(admin, URL_R)).statusCode).toBe(200);

    await criarFuncionarioA(w, empA);
    const f = await entrarComo(w, EMAIL_FUNCIONARIO_A);
    const antes = await fotoDoBanco();
    for (const url of [URL_R, `${URL_R}/perguntas/${pergunta.id}`, `${URL_R}/${resposta}/editar`]) {
      expect((await obter(f, url)).statusCode, url).toBe(403);
    }
    const envios: [string, Record<string, string>][] = [
      [
        `${URL_R}/perguntas/${pergunta.id}`,
        { modo: "guardar", resposta: "Sim.", pergunta_guardada: PERGUNTA, substitui: "" },
      ],
      [`${URL_R}/perguntas/${pergunta.id}/dispensar`, {}],
      [`${URL_R}/${resposta}/editar`, { pergunta: "Aceita cartão?", resposta: "Não.", versao: "" }],
      [`${URL_R}/${resposta}/desativar`, {}],
      [`${URL_R}/${resposta}/reativar`, {}],
    ];
    for (const [url, campos] of envios) {
      expect((await postarLogado(f, url, campos)).statusCode, url).toBe(403);
    }
    expect(await fotoDoBanco()).toBe(antes);
  });

  it("POST sem _csrf dá 403 e nada é gravado", async () => {
    const pergunta = await perguntaDoCliente(PERGUNTA);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const antes = await fotoDoBanco();
    const r1 = await postarForm(s, `${URL_R}/perguntas/${pergunta.id}`, {
      modo: "guardar",
      resposta: RESPOSTA,
      pergunta_guardada: PERGUNTA,
      substitui: "",
    });
    expect(r1.statusCode).toBe(403);
    expect(
      (await postarForm(s, `${URL_R}/perguntas/${pergunta.id}/dispensar`, {})).statusCode,
    ).toBe(403);
    expect(await fotoDoBanco()).toBe(antes);
  });

  it("empresa B recebe 404 em cada rota com id da A, e nada muda", async () => {
    const pergunta = await perguntaDoCliente(PERGUNTA);
    const resposta = await respostaSemeada("Aceita cartão?", "Aceitamos.");
    const sB = await entrarComo(w, EMAIL_DONO_B);
    const antes = await fotoDoBanco();
    expect((await obter(sB, `${URL_R}/perguntas/${pergunta.id}`)).statusCode).toBe(404);
    expect(
      (
        await postarLogado(sB, `${URL_R}/perguntas/${pergunta.id}`, {
          modo: "guardar",
          resposta: RESPOSTA,
          pergunta_guardada: PERGUNTA,
          substitui: "",
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await postarLogado(sB, `${URL_R}/perguntas/${pergunta.id}/dispensar`, {})).statusCode,
    ).toBe(404);
    expect((await obter(sB, `${URL_R}/${resposta}/editar`)).statusCode).toBe(404);
    expect(
      (
        await postarLogado(sB, `${URL_R}/${resposta}/editar`, {
          pergunta: "Aceita cartão?",
          resposta: "Não.",
          versao: `${resposta}.000000000000`,
        })
      ).statusCode,
    ).toBe(404);
    expect((await postarLogado(sB, `${URL_R}/${resposta}/desativar`, {})).statusCode).toBe(404);
    expect((await postarLogado(sB, `${URL_R}/${resposta}/reativar`, {})).statusCode).toBe(404);
    expect(await fotoDoBanco()).toBe(antes);
  });

  it("uuid torto e id inexistente dão 404", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    expect((await obter(s, `${URL_R}/perguntas/nao-e-uuid`)).statusCode).toBe(404);
    expect((await obter(s, `${URL_R}/${crypto.randomUUID()}/editar`)).statusCode).toBe(404);
  });
});

describe("a lista", () => {
  it("mostra as perguntas, as respostas, as notas e o contador de letras", async () => {
    await perguntaDoCliente(PERGUNTA);
    await respostaSemeada("Aceita cartão?", "Aceitamos.");
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, URL_R);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Perguntas esperando você");
    expect(r.body).toContain(`“${PERGUNTA}”`);
    expect(r.body).toContain(
      "Estas respostas vão em toda conversa. Preço não entra aqui: ele fica na tabela de serviços.",
    );
    expect(r.body).toContain("Você usou 50 de 4.000 letras.");
    expect(r.body).toContain("Desativar");
    expect(r.body).toContain("Editar");
  });

  it("a lista vazia diz isso nas duas seções", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, URL_R);
    expect(r.body).toContain("Nenhuma pergunta esperando.");
    expect(r.body).toContain("Nenhuma resposta guardada até agora.");
    expect(r.body).toContain("Você usou 0 de 4.000 letras.");
  });

  it("pergunta com <script> e </respostas_do_negocio> sai escapada", async () => {
    await perguntaDoCliente('<script>alert("x")</script> </respostas_do_negocio>');
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, URL_R);
    expect(r.body).toContain("&lt;script&gt;");
    expect(r.body).toContain("&lt;/respostas_do_negocio&gt;");
    expect(r.body).not.toContain("<script>alert");
    expect(r.body).not.toContain("</respostas_do_negocio>");
  });

  it("a contagem em pt-BR aparece com a lista cheia pela metade", async () => {
    await encherAte(w.db, empA, mundo.contaDonoA, 3174);
    const s = await entrarComo(w, EMAIL_DONO_A);
    expect((await obter(s, URL_R)).body).toContain("Você usou 3.174 de 4.000 letras.");
  });
});

describe("responder pelo painel", () => {
  it("Enviar e guardar: o cliente recebe o texto exato, a resposta fica guardada e a pergunta fecha", async () => {
    const pergunta = await perguntaDoCliente(PERGUNTA);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const tela = await obter(s, `${URL_R}/perguntas/${pergunta.id}`);
    expect(tela.body).toContain(">Enviar e guardar</button>");
    expect(tela.body).toContain(">Só desta vez</button>");
    const r = await postarLogado(s, `${URL_R}/perguntas/${pergunta.id}`, {
      modo: "guardar",
      resposta: RESPOSTA,
      pergunta_guardada: PERGUNTA,
      substitui: "",
    });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`${URL_R}?ok=enviada_guardada`);
    expect((await obter(s, r.headers.location as string)).body).toContain(
      "Pronto. O cliente recebeu a resposta, e eu vou responder assim sempre.",
    );
    expect(await estadoDaPergunta(pergunta.id)).toMatchObject({
      estado: "respondida",
      guardou: true,
      entregue: true,
    });
    expect(await respostasDoBanco()).toEqual([
      { pergunta: PERGUNTA, texto: RESPOSTA, ativa: true },
    ]);
    expect(await ultimaMensagemDa(pergunta.conversaId)).toBe(textoParaCliente(PERGUNTA, RESPOSTA));
  });

  it("Só desta vez: o cliente recebe, e nada é guardado", async () => {
    const pergunta = await perguntaDoCliente(PERGUNTA);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await postarLogado(s, `${URL_R}/perguntas/${pergunta.id}`, {
      modo: "so_desta_vez",
      resposta: RESPOSTA,
      pergunta_guardada: "",
      substitui: "",
    });
    expect(r.headers.location).toBe(`${URL_R}?ok=enviada`);
    expect(await respostasDoBanco()).toEqual([]);
    expect(await estadoDaPergunta(pergunta.id)).toMatchObject({
      estado: "respondida",
      guardou: false,
      entregue: true,
    });
    expect(await ultimaMensagemDa(pergunta.conversaId)).toBe(textoParaCliente(PERGUNTA, RESPOSTA));
  });

  it("janela fechada: sem o botão 'Só desta vez'; o POST forçado dá 400 e a pergunta continua; 'Guardar' só guarda", async () => {
    const pergunta = await perguntaDoCliente(PERGUNTA, { janela: false });
    const s = await entrarComo(w, EMAIL_DONO_A);
    const tela = await obter(s, `${URL_R}/perguntas/${pergunta.id}`);
    expect(tela.body).toContain(
      "O cliente não vai receber: já passaram 24 horas da última mensagem dele. Posso guardar para os próximos.",
    );
    expect(tela.body).not.toContain('value="so_desta_vez"');
    expect(tela.body).toContain('value="guardar"');
    expect(tela.body).toContain(">Guardar</button>");
    expect(tela.body).not.toContain("Enviar e guardar");

    const forcado = await postarLogado(s, `${URL_R}/perguntas/${pergunta.id}`, {
      modo: "so_desta_vez",
      resposta: RESPOSTA,
      pergunta_guardada: "",
      substitui: "",
    });
    expect(forcado.statusCode).toBe(400);
    expect(forcado.body).toContain(SO_DESTA_VEZ_SEM_JANELA);
    expect(await estadoDaPergunta(pergunta.id)).toMatchObject({ estado: "esperando" });

    const guardar = await postarLogado(s, `${URL_R}/perguntas/${pergunta.id}`, {
      modo: "guardar",
      resposta: RESPOSTA,
      pergunta_guardada: PERGUNTA,
      substitui: "",
    });
    expect(guardar.headers.location).toBe(`${URL_R}?ok=guardada`);
    expect(await estadoDaPergunta(pergunta.id)).toMatchObject({
      estado: "respondida",
      guardou: true,
      entregue: false,
    });
    expect(await respostasDoBanco()).toHaveLength(1);
  });

  it("valor, telefone, vazio, 601 letras e pergunta vazia: 400 com o texto de volta, a frase no campo certo e nada gravado", async () => {
    const pergunta = await perguntaDoCliente(PERGUNTA);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const antes = await fotoDoBanco();
    const casos: [Record<string, string>, string, string][] = [
      [
        {
          modo: "guardar",
          resposta: "Custa R$ 30 o corte.",
          pergunta_guardada: PERGUNTA,
          substitui: "",
        },
        "erro-resposta",
        FRASE_VALOR,
      ],
      [
        {
          modo: "guardar",
          resposta: "Ligue para 11 99999-1234 e marque.",
          pergunta_guardada: PERGUNTA,
          substitui: "",
        },
        "erro-resposta",
        FRASE_CONTATO,
      ],
      [
        { modo: "guardar", resposta: "", pergunta_guardada: PERGUNTA, substitui: "" },
        "erro-resposta",
        "Escreva a resposta.",
      ],
      [
        { modo: "guardar", resposta: "a".repeat(601), pergunta_guardada: PERGUNTA, substitui: "" },
        "erro-resposta",
        "A resposta passou de 600 letras. Encurte, por favor.",
      ],
      [
        { modo: "guardar", resposta: RESPOSTA, pergunta_guardada: "", substitui: "" },
        "erro-pergunta_guardada",
        "Escreva a pergunta.",
      ],
    ];
    for (const [campos, campo, frase] of casos) {
      const r = await postarLogado(s, `${URL_R}/perguntas/${pergunta.id}`, campos);
      expect(r.statusCode, frase).toBe(400);
      expect(r.body).toContain(`id="${campo}">${frase}`);
      if (campos.resposta !== undefined && campos.resposta.length < 100) {
        expect(r.body).toContain(campos.resposta);
      }
      expect(r.body).toContain(`>${campos.pergunta_guardada}</textarea>`);
    }
    expect(await fotoDoBanco()).toBe(antes);
    expect(await estadoDaPergunta(pergunta.id)).toMatchObject({ estado: "esperando" });
    expect(w.servidor.logs.texto()).not.toContain("Custa R$ 30");
    expect(w.servidor.logs.texto()).not.toContain("99999-1234");
  });

  it("a opção de 'Trocar' mostra 'Pergunta: resposta' cortado em 80 letras, com reticências", async () => {
    const pergunta = await perguntaDoCliente(PERGUNTA);
    await respostaSemeada("p".repeat(100), "t".repeat(100));
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, `${URL_R}/perguntas/${pergunta.id}`);
    const opcao = /<option value="[0-9a-f-]{36}\.[0-9a-f]{12}">([^<]*)<\/option>/.exec(r.body)?.[1];
    expect(opcao).toBe(`${"p".repeat(79)}…`);
    expect([...(opcao ?? "")]).toHaveLength(80);
  });

  it("modo fora dos dois valores dá 400", async () => {
    const pergunta = await perguntaDoCliente(PERGUNTA);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await postarLogado(s, `${URL_R}/perguntas/${pergunta.id}`, {
      modo: "outro",
      resposta: RESPOSTA,
      pergunta_guardada: PERGUNTA,
      substitui: "",
    });
    expect(r.statusCode).toBe(400);
    expect(await estadoDaPergunta(pergunta.id)).toMatchObject({ estado: "esperando" });
  });

  it("trocar uma resposta: a versão velha é recusada; a versão de agora troca a resposta", async () => {
    const pergunta = await perguntaDoCliente(PERGUNTA);
    const idResposta = await respostaSemeada(PERGUNTA, RESPOSTA);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const telaAntes = await obter(s, `${URL_R}/perguntas/${pergunta.id}`);
    const versaoVelha = versaoNaTela(telaAntes.body, "substitui");
    expect(versaoVelha.startsWith(`${idResposta}.`)).toBe(true);

    // Outra pessoa muda a resposta antes do envio: a versão da tela fica velha.
    const editada = await postarLogado(s, `${URL_R}/${idResposta}/editar`, {
      pergunta: PERGUNTA,
      resposta: "Temos estacionamento pago na rua de trás.",
      versao: versaoNaTela((await obter(s, `${URL_R}/${idResposta}/editar`)).body, "versao"),
    });
    expect(editada.headers.location).toBe(`${URL_R}?ok=salva`);

    const velha = await postarLogado(s, `${URL_R}/perguntas/${pergunta.id}`, {
      modo: "guardar",
      resposta: "Nova resposta sobre estacionamento.",
      pergunta_guardada: PERGUNTA,
      substitui: versaoVelha,
    });
    expect(velha.statusCode).toBe(400);
    expect(velha.body).toContain(MUDOU);
    expect(await estadoDaPergunta(pergunta.id)).toMatchObject({ estado: "esperando" });

    const versaoNova = versaoNaTela(
      (await obter(s, `${URL_R}/perguntas/${pergunta.id}`)).body,
      "substitui",
    );
    const troca = await postarLogado(s, `${URL_R}/perguntas/${pergunta.id}`, {
      modo: "guardar",
      resposta: "Nova resposta sobre estacionamento.",
      pergunta_guardada: PERGUNTA,
      substitui: versaoNova,
    });
    expect(troca.headers.location).toBe(`${URL_R}?ok=enviada_guardada`);
    expect(await respostasDoBanco()).toEqual([
      { pergunta: PERGUNTA, texto: "Nova resposta sobre estacionamento.", ativa: true },
    ]);
  });

  it("duas decisões seguidas: a segunda vai para a lista com 'já decidida' e nada é enviado de novo", async () => {
    const pergunta = await perguntaDoCliente(PERGUNTA);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const campos = {
      modo: "so_desta_vez",
      resposta: RESPOSTA,
      pergunta_guardada: "",
      substitui: "",
    };
    expect((await postarLogado(s, `${URL_R}/perguntas/${pergunta.id}`, campos)).statusCode).toBe(
      303,
    );
    const segunda = await postarLogado(s, `${URL_R}/perguntas/${pergunta.id}`, campos);
    expect(segunda.statusCode).toBe(303);
    expect(segunda.headers.location).toBe(`${URL_R}?aviso=ja_decidida`);
    expect((await obter(s, `${URL_R}?aviso=ja_decidida`)).body).toContain(JA_DECIDIDA);
    const tela = await obter(s, `${URL_R}/perguntas/${pergunta.id}`);
    expect(tela.statusCode).toBe(303);
    expect(tela.headers.location).toBe(`${URL_R}?aviso=ja_decidida`);
    expect(await estadoDaPergunta(pergunta.id)).toMatchObject({ estado: "respondida" });
  });

  it("lista cheia: 'Enviar e guardar' é recusado com a frase; 'Só desta vez' continua valendo", async () => {
    await encherAte(w.db, empA, mundo.contaDonoA, 3500);
    const pergunta = await perguntaDoCliente(PERGUNTA);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const grande = "p".repeat(200);
    const recusa = await postarLogado(s, `${URL_R}/perguntas/${pergunta.id}`, {
      modo: "guardar",
      resposta: "t".repeat(600),
      pergunta_guardada: grande,
      substitui: "",
    });
    expect(recusa.statusCode).toBe(400);
    expect(recusa.body).toContain(LISTA_CHEIA);
    expect(await estadoDaPergunta(pergunta.id)).toMatchObject({ estado: "esperando" });
    const so = await postarLogado(s, `${URL_R}/perguntas/${pergunta.id}`, {
      modo: "so_desta_vez",
      resposta: RESPOSTA,
      pergunta_guardada: "",
      substitui: "",
    });
    expect(so.headers.location).toBe(`${URL_R}?ok=enviada`);
  });

  it("dispensar: o cliente não recebe nada; de novo vai para 'já decidida'; id inexistente dá 404", async () => {
    const pergunta = await perguntaDoCliente(PERGUNTA);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await postarLogado(s, `${URL_R}/perguntas/${pergunta.id}/dispensar`, {});
    expect(r.headers.location).toBe(`${URL_R}?ok=dispensada`);
    expect((await obter(s, r.headers.location as string)).body).toContain(
      "Pergunta dispensada. O cliente não recebeu nada.",
    );
    expect(await estadoDaPergunta(pergunta.id)).toMatchObject({
      estado: "dispensada",
      entregue: false,
    });
    expect(await ultimaMensagemDa(pergunta.conversaId)).toBeUndefined();
    const de_novo = await postarLogado(s, `${URL_R}/perguntas/${pergunta.id}/dispensar`, {});
    expect(de_novo.headers.location).toBe(`${URL_R}?aviso=ja_decidida`);
    const sem = await postarLogado(s, `${URL_R}/${crypto.randomUUID()}/dispensar`, {});
    expect(sem.statusCode).toBe(404);
  });

  it("pergunta ilegível: sem formulário de resposta, com o aviso e Dispensar; POST forçado dá 400", async () => {
    const conversa = await abrirConversa(w.s, empA, { telefone: telefoneTeste(299) });
    const id = await comoDonoAtor(w.db.dono, empA, ATOR_SECRETARIA, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO public.perguntas_ao_dono (empresa_id, conversa_id, telefone_indice, pergunta)
         SELECT $1, c.id, c.telefone_indice, $3 FROM public.conversas c
          WHERE c.empresa_id = $1 AND c.id = $2 RETURNING id`,
        [empA, conversa.id, Buffer.concat([Buffer.from([1]), Buffer.alloc(40, 7)])],
      );
      return String(rows[0]?.id);
    });
    const s = await entrarComo(w, EMAIL_DONO_A);
    const tela = await obter(s, `${URL_R}/perguntas/${id}`);
    expect(tela.body).toContain("Não consigo ler esta pergunta.");
    expect(tela.body).not.toContain('name="resposta"');
    expect(tela.body).toContain(`${URL_R}/perguntas/${id}/dispensar`);
    const forcado = await postarLogado(s, `${URL_R}/perguntas/${id}`, {
      modo: "guardar",
      resposta: RESPOSTA,
      pergunta_guardada: PERGUNTA,
      substitui: "",
    });
    expect(forcado.statusCode).toBe(400);
    expect(await estadoDaPergunta(id)).toMatchObject({ estado: "esperando" });
  });
});

describe("respostas guardadas: editar, desativar e reativar", () => {
  it("editar: salva a mudança, sem mudança volta à lista sem aviso, e versão velha dá 400", async () => {
    const id = await respostaSemeada(PERGUNTA, RESPOSTA);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const tela = await obter(s, `${URL_R}/${id}/editar`);
    expect(tela.statusCode).toBe(200);
    expect(tela.body).toContain(`>${PERGUNTA}</textarea>`);
    const versao = versaoNaTela(tela.body, "versao");
    const sem = await postarLogado(s, `${URL_R}/${id}/editar`, {
      pergunta: PERGUNTA,
      resposta: RESPOSTA,
      versao,
    });
    expect(sem.headers.location).toBe(URL_R);

    const salva = await postarLogado(s, `${URL_R}/${id}/editar`, {
      pergunta: PERGUNTA,
      resposta: "Temos estacionamento pago.",
      versao,
    });
    expect(salva.headers.location).toBe(`${URL_R}?ok=salva`);
    expect(await respostasDoBanco()).toEqual([
      { pergunta: PERGUNTA, texto: "Temos estacionamento pago.", ativa: true },
    ]);

    const velha = await postarLogado(s, `${URL_R}/${id}/editar`, {
      pergunta: PERGUNTA,
      resposta: "Outra coisa.",
      versao,
    });
    expect(velha.statusCode).toBe(400);
    expect(velha.body).toContain(MUDOU);
    expect(await respostasDoBanco()).toEqual([
      { pergunta: PERGUNTA, texto: "Temos estacionamento pago.", ativa: true },
    ]);
  });

  it("editar com preço: 400 com a frase no campo e o texto digitado de volta", async () => {
    const id = await respostaSemeada(PERGUNTA, RESPOSTA);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const versao = versaoNaTela((await obter(s, `${URL_R}/${id}/editar`)).body, "versao");
    const r = await postarLogado(s, `${URL_R}/${id}/editar`, {
      pergunta: PERGUNTA,
      resposta: "Custa R$ 30 o corte.",
      versao,
    });
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain(`id="erro-resposta">${FRASE_VALOR}`);
    expect(r.body).toContain("Custa R$ 30 o corte.");
    expect(await respostasDoBanco()).toEqual([
      { pergunta: PERGUNTA, texto: RESPOSTA, ativa: true },
    ]);
  });

  it("resposta desativada: editar (GET e POST) volta com o aviso e nada muda", async () => {
    const id = await respostaSemeada(PERGUNTA, RESPOSTA, false);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const g = await obter(s, `${URL_R}/${id}/editar`);
    expect(g.headers.location).toBe(`${URL_R}?aviso=desativada`);
    const p = await postarLogado(s, `${URL_R}/${id}/editar`, {
      pergunta: PERGUNTA,
      resposta: "Outra.",
      versao: `${id}.000000000000`,
    });
    expect(p.headers.location).toBe(`${URL_R}?aviso=desativada`);
    expect((await obter(s, p.headers.location as string)).body).toContain(
      "Reative a resposta antes de editar.",
    );
  });

  it("desativar e reativar: a lista mostra o selo e o botão certo; repetir não muda nada", async () => {
    const id = await respostaSemeada(PERGUNTA, RESPOSTA);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const desativa = await postarLogado(s, `${URL_R}/${id}/desativar`, {});
    expect(desativa.headers.location).toBe(`${URL_R}?ok=desativada`);
    const lista = await obter(s, desativa.headers.location as string);
    expect(lista.body).toContain(
      "Resposta desativada. Se perguntarem, a secretária volta a consultar você.",
    );
    expect(lista.body).toContain('class="ax-selo vazado">desativada');
    expect(lista.body).toContain(`${URL_R}/${id}/reativar`);
    expect((await postarLogado(s, `${URL_R}/${id}/desativar`, {})).headers.location).toBe(
      `${URL_R}?ok=desativada`,
    );
    const reativa = await postarLogado(s, `${URL_R}/${id}/reativar`, {});
    expect(reativa.headers.location).toBe(`${URL_R}?ok=reativada`);
    expect((await obter(s, reativa.headers.location as string)).body).toContain(
      "Resposta reativada.",
    );
    expect((await postarLogado(s, `${URL_R}/${id}/reativar`, {})).headers.location).toBe(
      `${URL_R}?ok=reativada`,
    );
    expect(await respostasDoBanco()).toEqual([
      { pergunta: PERGUNTA, texto: RESPOSTA, ativa: true },
    ]);
  });

  it("reativar com a lista cheia volta com 'lista cheia' e a resposta continua desativada", async () => {
    const id = await respostaSemeada("Horario?", "x".repeat(60));
    const s = await entrarComo(w, EMAIL_DONO_A);
    await postarLogado(s, `${URL_R}/${id}/desativar`, {});
    await encherAte(w.db, empA, mundo.contaDonoA, 3950);
    const r = await postarLogado(s, `${URL_R}/${id}/reativar`, {});
    expect(r.headers.location).toBe(`${URL_R}?aviso=lista_cheia_reativar`);
    expect((await obter(s, r.headers.location as string)).body).toContain(
      "A lista de respostas está cheia (4.000 letras). Desative outra antes de reativar esta.",
    );
    expect((await respostasDoBanco()).find((x) => x.pergunta === "Horario?")?.ativa).toBe(false);
  });

  it("desativar uma resposta que já foi desativada por outra pessoa não dá erro", async () => {
    const id = await respostaSemeada(PERGUNTA, RESPOSTA, false);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await postarLogado(s, `${URL_R}/${id}/desativar`, {});
    expect(r.headers.location).toBe(`${URL_R}?ok=desativada`);
  });
});

describe("contagens e avisos no início e em Avisos", () => {
  it("o início mostra a frase de 0, 1 e 2 perguntas, sem somar em 'conversas precisam de você'", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    expect((await obter(s, "/painel")).body).not.toContain("esperando a sua resposta");

    await perguntaDoCliente("Pergunta um?");
    const um = await obter(s, "/painel");
    expect(um.body).toContain("1 pergunta de cliente esperando a sua resposta");
    expect(um.body).toContain(`href="${URL_R}"`);
    expect(um.body).not.toContain("conversas precisam de você");

    await perguntaDoCliente("Pergunta dois?");
    expect((await obter(s, "/painel")).body).toContain(
      "2 perguntas de clientes esperando a sua resposta",
    );
  });

  it("Avisos: com perguntas, mostra o bloco e não diz 'Nenhum aviso pendente'; sem, diz isso", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    expect((await obter(s, "/painel/secretaria/avisos")).body).toContain("Nenhum aviso pendente.");
    await perguntaDoCliente(PERGUNTA);
    const r = await obter(s, "/painel/secretaria/avisos");
    expect(r.body).not.toContain("Nenhum aviso pendente.");
    expect(r.body).toContain("1 pergunta de cliente esperando a sua resposta");
    expect(r.body).toContain(`href="${URL_R}"`);
  });

  it("os links 'Perguntas e respostas' estão na Secretária e nos Avisos", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    expect((await obter(s, "/painel/secretaria")).body).toContain(
      `<a href="${URL_R}">Perguntas e respostas</a>`,
    );
    expect((await obter(s, "/painel/secretaria/avisos")).body).toContain(
      `<a href="${URL_R}">Perguntas e respostas</a>`,
    );
  });

  it("o dono de outra empresa não vê as perguntas desta", async () => {
    await perguntaDoCliente(PERGUNTA);
    const sB = await entrarComo(w, EMAIL_DONO_B);
    expect((await obter(sB, "/painel")).body).not.toContain("esperando a sua resposta");
  });
});

// ---------------------------------------------------------------------------------------------
// Volta de "Trocar" com versão velha (etapa 4, item 5): a opção atual do mesmo id fica marcada
// ---------------------------------------------------------------------------------------------

const TEXTO_DESATIVADA_NA_TROCA =
  "A resposta que você ia trocar foi desativada. Escolha outra ou guarde como nova.";
const TEXTO_TROCADO = "Nova resposta sobre estacionamento.";

/** A opção que a página marcou com `selected` (`""` = "Não, é uma resposta nova"), ou `null`. */
function opcaoSelecionada(html: string): string | null {
  const m = /<option value="([^"]*)" selected>/.exec(html);
  return m === null ? null : (m[1] ?? "");
}

const enviarTroca = (s: ServidorDeTeste, perguntaId: string, substitui: string) =>
  postarLogado(s, `${URL_R}/perguntas/${perguntaId}`, {
    modo: "guardar",
    resposta: TEXTO_TROCADO,
    pergunta_guardada: PERGUNTA,
    substitui,
  });

async function mudarTextoDaResposta(id: string, de: string, para: string): Promise<void> {
  const r = await mudarPeloPainel({
    empresaId: empA,
    conta: mundo.contaDonoA,
    item: {
      alvo: "resposta",
      id,
      nome: PERGUNTA,
      antes: { pergunta: PERGUNTA, texto: de },
      depois: { pergunta: PERGUNTA, texto: para },
    },
  });
  expect(r.ok).toBe(true);
}

async function desativarDireto(id: string): Promise<void> {
  const r = await mudarPeloPainel({
    empresaId: empA,
    conta: mundo.contaDonoA,
    item: {
      alvo: "resposta",
      id,
      nome: PERGUNTA,
      antes: { ativa: true },
      depois: { ativa: false },
    },
  });
  expect(r.ok).toBe(true);
}

describe("volta de Trocar com versão velha", () => {
  it("resposta mudada e ainda ativa: a volta marca a versão atual do mesmo id, e o segundo envio troca em vez de duplicar", async () => {
    const pergunta = await perguntaDoCliente(PERGUNTA);
    const idResposta = await respostaSemeada(PERGUNTA, RESPOSTA);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const versaoVelha = versaoNaTela(
      (await obter(s, `${URL_R}/perguntas/${pergunta.id}`)).body,
      "substitui",
    );
    await mudarTextoDaResposta(idResposta, RESPOSTA, "Temos estacionamento pago na rua de trás.");

    const velha = await enviarTroca(s, pergunta.id, versaoVelha);
    expect(velha.statusCode).toBe(400);
    expect(velha.body).toContain(MUDOU);
    const versaoAtual = versaoNaTela(
      (await obter(s, `${URL_R}/perguntas/${pergunta.id}`)).body,
      "substitui",
    );
    expect(versaoAtual).not.toBe(versaoVelha);
    expect(versaoAtual.startsWith(`${idResposta}.`)).toBe(true);
    expect(opcaoSelecionada(velha.body)).toBe(versaoAtual);

    const troca = await enviarTroca(s, pergunta.id, opcaoSelecionada(velha.body) ?? "");
    expect(troca.headers.location).toBe(`${URL_R}?ok=enviada_guardada`);
    expect(await respostasDoBanco()).toEqual([
      { pergunta: PERGUNTA, texto: TEXTO_TROCADO, ativa: true },
    ]);
  });

  it("resposta desativada depois da leitura: o aviso diz que foi desativada e 'Trocar' volta a 'resposta nova'", async () => {
    const pergunta = await perguntaDoCliente(PERGUNTA);
    const idResposta = await respostaSemeada(PERGUNTA, RESPOSTA);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const versaoVelha = versaoNaTela(
      (await obter(s, `${URL_R}/perguntas/${pergunta.id}`)).body,
      "substitui",
    );
    await desativarDireto(idResposta);

    const velha = await enviarTroca(s, pergunta.id, versaoVelha);
    expect(velha.statusCode).toBe(400);
    expect(velha.body).toContain(TEXTO_DESATIVADA_NA_TROCA);
    expect(velha.body).not.toContain(MUDOU);
    expect(opcaoSelecionada(velha.body)).toBe("");
    expect(await estadoDaPergunta(pergunta.id)).toMatchObject({ estado: "esperando" });
  });

  it("ja_alterado na volta: a versão atual do mesmo id fica marcada e a pergunta segue esperando", async () => {
    const pergunta = await perguntaDoCliente(PERGUNTA);
    const idResposta = await respostaSemeada(PERGUNTA, RESPOSTA);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const versaoVelha = versaoNaTela(
      (await obter(s, `${URL_R}/perguntas/${pergunta.id}`)).body,
      "substitui",
    );
    // A mudança acontece entre a leitura da versão (que ainda confere) e a gravação.
    vi.mocked(responderPeloPainel).mockImplementationOnce(async () => {
      await mudarTextoDaResposta(idResposta, RESPOSTA, "Temos estacionamento pago na rua de trás.");
      return { ok: false, motivo: "ja_alterado" };
    });

    const velha = await enviarTroca(s, pergunta.id, versaoVelha);
    expect(velha.statusCode).toBe(400);
    expect(velha.body).toContain(MUDOU);
    const versaoAtual = versaoNaTela(
      (await obter(s, `${URL_R}/perguntas/${pergunta.id}`)).body,
      "substitui",
    );
    expect(versaoAtual).not.toBe(versaoVelha);
    expect(opcaoSelecionada(velha.body)).toBe(versaoAtual);
    expect(await estadoDaPergunta(pergunta.id)).toMatchObject({ estado: "esperando" });
  });

  it("ja_alterado na volta e a resposta foi desativada: o aviso muda e 'Trocar' volta a 'resposta nova'", async () => {
    const pergunta = await perguntaDoCliente(PERGUNTA);
    const idResposta = await respostaSemeada(PERGUNTA, RESPOSTA);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const versaoVelha = versaoNaTela(
      (await obter(s, `${URL_R}/perguntas/${pergunta.id}`)).body,
      "substitui",
    );
    vi.mocked(responderPeloPainel).mockImplementationOnce(async () => {
      await desativarDireto(idResposta);
      return { ok: false, motivo: "ja_alterado" };
    });

    const velha = await enviarTroca(s, pergunta.id, versaoVelha);
    expect(velha.statusCode).toBe(400);
    expect(velha.body).toContain(TEXTO_DESATIVADA_NA_TROCA);
    expect(velha.body).not.toContain(MUDOU);
    expect(opcaoSelecionada(velha.body)).toBe("");
    expect(await estadoDaPergunta(pergunta.id)).toMatchObject({ estado: "esperando" });
  });
});

describe("formulários e lista (correção 3B)", () => {
  it("Guardar para a pergunta e Pergunta (edição) são áreas de texto: nenhum input de texto nos formulários", async () => {
    const pergunta = await perguntaDoCliente(PERGUNTA);
    const id = await respostaSemeada(PERGUNTA, RESPOSTA);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const tela = await obter(s, `${URL_R}/perguntas/${pergunta.id}`);
    expect(tela.body).not.toMatch(/<input type="text"/);
    expect(tela.body).toContain('<textarea name="pergunta_guardada" rows="2"');
    const edicao = await obter(s, `${URL_R}/${id}/editar`);
    expect(edicao.body).not.toMatch(/<input type="text"/);
    expect(edicao.body).toContain('<textarea name="pergunta" rows="2"');
  });

  it("quebras de linha e espaços repetidos viram um espaço antes de guardar (pergunta e edição)", async () => {
    const pergunta = await perguntaDoCliente(PERGUNTA);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await postarLogado(s, `${URL_R}/perguntas/${pergunta.id}`, {
      modo: "guardar",
      resposta: RESPOSTA,
      pergunta_guardada: "Tem   estacionamento\n\nna rua?",
      substitui: "",
    });
    expect(r.statusCode).toBe(303);
    expect(await respostasDoBanco()).toEqual([
      { pergunta: "Tem estacionamento na rua?", texto: RESPOSTA, ativa: true },
    ]);

    const id = await respostaSemeada("Aceita cartão?", "Aceitamos.");
    const tela = await obter(s, `${URL_R}/${id}/editar`);
    const e = await postarLogado(s, `${URL_R}/${id}/editar`, {
      pergunta: "Aceita\r\n  cartão   de crédito?",
      resposta: "Aceitamos.",
      versao: versaoNaTela(tela.body, "versao"),
    });
    expect(e.statusCode).toBe(303);
    expect((await respostasDoBanco()).find((x) => x.texto === "Aceitamos.")?.pergunta).toBe(
      "Aceita cartão de crédito?",
    );
  });

  it("C13: 'Só desta vez' com pergunta de preço e resposta só com número: 400 com a frase de preço e nada muda", async () => {
    const pergunta = await perguntaDoCliente("Quanto custa o corte infantil?");
    const s = await entrarComo(w, EMAIL_DONO_A);
    const antes = await fotoDoBanco();
    const msgAntes = await ultimaMensagemDa(pergunta.conversaId);
    const r = await postarLogado(s, `${URL_R}/perguntas/${pergunta.id}`, {
      modo: "so_desta_vez",
      resposta: "30",
      pergunta_guardada: "",
      substitui: "",
    });
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain(`id="erro-resposta">${FRASE_VALOR}`);
    expect(await fotoDoBanco()).toBe(antes);
    expect(await estadoDaPergunta(pergunta.id)).toMatchObject({ estado: "esperando" });
    expect(await ultimaMensagemDa(pergunta.conversaId)).toBe(msgAntes);
  });

  it("Trocar: a ajuda sob a seleção diz que a pergunta e a resposta antigas saem", async () => {
    const pergunta = await perguntaDoCliente(PERGUNTA);
    await respostaSemeada("Aceita cartão?", "Aceitamos.");
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, `${URL_R}/perguntas/${pergunta.id}`);
    expect(r.body).toContain(
      "Se escolher uma, a pergunta e a resposta antigas saem e ficam estas.",
    );
  });

  it("lista: Responder é o botão principal; Dispensar, Editar, Desativar e Reativar são de contorno; a nota do Dispensar aparece", async () => {
    const pergunta = await perguntaDoCliente(PERGUNTA);
    const ativa = await respostaSemeada("Aceita cartão?", "Aceitamos.");
    await respostaSemeada("Atende criança?", "Sim.", false);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, URL_R);
    expect(r.body).toContain('<div class="pn-pagina">');
    expect(r.body).toContain(
      `<a class="ax-botao" href="${URL_R}/perguntas/${pergunta.id}">Responder</a>`,
    );
    expect(r.body).toContain('class="ax-botao linha">Dispensar</button>');
    expect(r.body).toContain("Dispensar não avisa o cliente.");
    expect(r.body).toContain(
      `<a class="ax-botao linha" href="${URL_R}/${ativa}/editar">Editar</a>`,
    );
    expect(r.body).toContain('class="ax-botao linha">Desativar</button>');
    expect(r.body).toContain('class="ax-botao linha">Reativar</button>');
  });

  it("o que o cliente recebe: 'O cliente vai receber:' e, em linha própria, a frase com [a sua resposta]", async () => {
    const pergunta = await perguntaDoCliente(PERGUNTA);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, `${URL_R}/perguntas/${pergunta.id}`);
    expect(r.body).toContain('<p class="ax-nota">O cliente vai receber:</p>');
    expect(r.body).toContain(
      `<p class="ax-nota pn-quebra">Sobre a sua pergunta &quot;${PERGUNTA}&quot;: [a sua resposta]</p>`,
    );
  });
});
