import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { obterCofre } from "../src/db/chaves.ts";
import { criarComEmpresa } from "../src/db/com-empresa.ts";
import { criarPool } from "../src/db/pool.ts";
import { criarRespostas } from "../src/db/respostas.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { ehTelefoneDeTeste } from "../src/dominio/secretaria.ts";
import { novoNavegador, postarLogado } from "./ajudantes/acesso.ts";
import { comoDono, urlAppTeste } from "./ajudantes/banco.ts";
import { ferramenta, texto } from "./ajudantes/modelo-falso.ts";
import { semearResposta } from "./ajudantes/respostas.ts";
import {
  avisosDe,
  inserirConversaDireta,
  telefoneReal,
  telefoneTeste,
} from "./ajudantes/secretaria.ts";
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

/**
 * T2. O simulador (`/painel/secretaria/testar`): acesso, configuração antes de testar, secretária
 * desligada, nova conversa com telefone de teste, POST, redirecionamento e GET com o modelo falso,
 * outra empresa e conversa que não é de teste (404), limite diário (429) e aviso de LGPD.
 * T3 (parte do simulador): o custo só aparece para o administrador atuando.
 * T6: nada do que foi digitado vai para o log.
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

async function configurar(empresa: EmpresaId = empA, tom: "formal" | "informal" = "informal") {
  const r = await w.s.config.salvarConfigSecretaria(empresa, w.db.ator, {
    nomeAtendente: "Ana",
    tom,
    informarPrecos: true,
    informacoesNegocio: "Atendemos de segunda a sábado.",
  });
  expect(r.ok).toBe(true);
}

const URL_TESTAR = "/painel/secretaria/testar";
const ER_ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** Cria uma conversa de teste pela tela e devolve o id. */
async function novaConversa(s: ServidorDeTeste): Promise<string> {
  const r = await postarLogado(s, `${URL_TESTAR}/nova`, {});
  expect(r.statusCode).toBe(303);
  const m = new RegExp(`^${URL_TESTAR}/(${ER_ID})$`).exec(String(r.headers.location));
  if (m?.[1] === undefined) {
    throw new Error(`redirecionamento inesperado: ${String(r.headers.location)}`);
  }
  return m[1];
}

const enviar = (s: ServidorDeTeste, id: string, t: string) =>
  postarLogado(s, `${URL_TESTAR}/${id}/mensagem`, { texto: t });

async function conversaNoBanco(empresa: EmpresaId, id: string) {
  return comoDono(w.db.dono, empresa, async (c) => {
    const r = await c.query<{
      canal: string;
      teste: boolean;
      iniciada_por: string | null;
      estado: string;
      contexto_empresa: string;
      versao_prompt: string;
      modelo_atual: string;
    }>(
      `SELECT canal, teste, iniciada_por, estado, contexto_empresa, versao_prompt, modelo_atual
         FROM public.conversas WHERE id = $1`,
      [id],
    );
    return r.rows[0];
  });
}

async function totalDeConversas(empresa: EmpresaId): Promise<number> {
  return comoDono(w.db.dono, empresa, async (c) => {
    const r = await c.query<{ n: number }>("SELECT count(*)::int AS n FROM public.conversas");
    return r.rows[0]?.n ?? -1;
  });
}

describe("T2 acesso e pré-condições", () => {
  it("o funcionário recebe 403 em todas as rotas do simulador", async () => {
    await configurar();
    await criarFuncionarioA(w, empA);
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const id = await novaConversa(dono);
    const s = await entrarComo(w, EMAIL_FUNCIONARIO_A);
    for (const url of [URL_TESTAR, `${URL_TESTAR}/${id}`]) {
      expect((await obter(s, url)).statusCode, url).toBe(403);
    }
    for (const url of [
      `${URL_TESTAR}/nova`,
      `${URL_TESTAR}/${id}/mensagem`,
      `${URL_TESTAR}/${id}/liberar`,
    ]) {
      expect((await postarLogado(s, url, { texto: "oi" })).statusCode, url).toBe(403);
    }
    expect(w.modelo().pedidos).toHaveLength(0);
  });

  it("sem sessão vai para /entrar", async () => {
    const r = await obter(novoNavegador(w.servidor), URL_TESTAR);
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/entrar");
  });

  it("sem nome de atendente configurado, a tela de teste leva à configuração", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, URL_TESTAR);
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/painel/secretaria?aviso=configurar");
    const cfg = await obter(s, String(r.headers.location));
    expect(cfg.body).toContain("Dê um nome à atendente antes de testar a secretária.");
  });

  it("nova conversa sem nome configurado também leva à configuração e não cria nada", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await postarLogado(s, `${URL_TESTAR}/nova`, {});
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/painel/secretaria?aviso=configurar");
    expect(await totalDeConversas(empA)).toBe(0);
  });

  it("POST sem CSRF dá 403 e não cria conversa nem chama o modelo", async () => {
    await configurar();
    const s = await entrarComo(w, EMAIL_DONO_A);
    const id = await novaConversa(s);
    const antes = await totalDeConversas(empA);
    expect((await postarForm(s, `${URL_TESTAR}/nova`, {})).statusCode).toBe(403);
    expect((await postarForm(s, `${URL_TESTAR}/${id}/mensagem`, { texto: "oi" })).statusCode).toBe(
      403,
    );
    expect((await postarForm(s, `${URL_TESTAR}/${id}/liberar`, {})).statusCode).toBe(403);
    expect(await totalDeConversas(empA)).toBe(antes);
    expect(w.modelo().pedidos).toHaveLength(0);
  });
});

describe("T2 nova conversa e mensagem (POST, redirecionamento, GET)", () => {
  it("a conversa nova usa um telefone do prefixo reservado +99900 e é de teste do simulador", async () => {
    await configurar();
    const s = await entrarComo(w, EMAIL_DONO_A);
    const id = await novaConversa(s);
    const conversa = await conversaNoBanco(empA, id);
    expect(conversa).toMatchObject({
      canal: "simulador",
      teste: true,
      iniciada_por: mundo.contaDonoA,
      estado: "ativa",
    });
    const { telefoneDaConversa } = await import("../src/db/secretaria-painel.ts");
    const telefone = await telefoneDaConversa(empA, id);
    expect(telefone?.startsWith("+99900")).toBe(true);
    expect(ehTelefoneDeTeste(telefone ?? "")).toBe(true);
  });

  it("o contexto congelado da conversa nova é o mesmo que a porta de canal monta", async () => {
    await configurar();
    const s = await entrarComo(w, EMAIL_DONO_A);
    const id = await novaConversa(s);
    w.usar([texto("Olá!")]);
    const r = await w.servidor.app.painel.secretaria?.receber({
      empresaId: empA,
      canal: "simulador",
      telefone: telefoneTeste(9),
      texto: "oi",
    });
    expect(r?.situacao).toBe("respondida");
    const pela = await conversaNoBanco(empA, id);
    const porta = await comoDono(w.db.dono, empA, async (c) => {
      const q = await c.query<{
        contexto_empresa: string;
        versao_prompt: string;
        modelo_atual: string;
      }>(
        "SELECT contexto_empresa, versao_prompt, modelo_atual FROM public.conversas WHERE id <> $1",
        [id],
      );
      return q.rows[0];
    });
    expect(pela?.contexto_empresa).toBe(porta?.contexto_empresa);
    expect(pela?.versao_prompt).toBe(porta?.versao_prompt);
    expect(pela?.modelo_atual).toBe(porta?.modelo_atual);
  });

  it("a tela da conversa mostra o aviso de LGPD, o formulário e começa vazia", async () => {
    await configurar();
    const s = await entrarComo(w, EMAIL_DONO_A);
    const id = await novaConversa(s);
    const g = await obter(s, `${URL_TESTAR}/${id}`);
    expect(g.statusCode).toBe(200);
    expect(g.body).toContain(
      "As mensagens deste teste são enviadas ao Claude, da Anthropic, nos Estados Unidos, para gerar as respostas. Não escreva dados reais de clientes.",
    );
    expect(g.body).toContain('name="texto"');
    expect(g.body).toContain('name="_csrf"');
    expect(g.body).toContain("Escreva como se fosse um cliente");
    expect(g.body).not.toContain("<script");
  });

  it("a lista de testes também leva o aviso de LGPD", async () => {
    await configurar();
    const s = await entrarComo(w, EMAIL_DONO_A);
    const g = await obter(s, URL_TESTAR);
    expect(g.statusCode).toBe(200);
    expect(g.body).toContain("Não escreva dados reais de clientes.");
    expect(g.body).toContain("Nova conversa de teste");
  });

  it("POST roda o turno com o modelo falso, responde 303 e o GET seguinte mostra a conversa", async () => {
    await configurar();
    const s = await entrarComo(w, EMAIL_DONO_A);
    const id = await novaConversa(s);
    w.usar([texto("Olá! Sou a Ana, assistente virtual do salão. Como posso ajudar?")]);

    const post = await enviar(s, id, "Oi, tudo bem?");
    expect(post.statusCode).toBe(303);
    expect(post.headers.location).toBe(`${URL_TESTAR}/${id}`);
    expect(post.body).toBe("");
    expect(w.modelo().pedidos).toHaveLength(1);

    const get = await obter(s, String(post.headers.location));
    expect(get.statusCode).toBe(200);
    expect(get.body).toContain("Oi, tudo bem?");
    expect(get.body).toContain("Olá! Sou a Ana, assistente virtual do salão. Como posso ajudar?");
    expect(get.body).toContain("Cliente de teste");
    expect(get.body).toContain("Ana");
    // O canal do simulador não envia nada de verdade.
    expect(w.saidas.map((x) => x.conversaId)).toEqual([id]);
  });

  it("duas mensagens seguidas continuam a mesma conversa", async () => {
    await configurar();
    const s = await entrarComo(w, EMAIL_DONO_A);
    const id = await novaConversa(s);
    w.usar([texto("Primeira resposta."), texto("Segunda resposta.")]);
    await enviar(s, id, "um");
    const p2 = await enviar(s, id, "dois");
    expect(p2.headers.location).toBe(`${URL_TESTAR}/${id}`);
    const g = await obter(s, `${URL_TESTAR}/${id}`);
    expect(g.body).toContain("Primeira resposta.");
    expect(g.body).toContain("Segunda resposta.");
    expect(await totalDeConversas(empA)).toBe(1);
  });

  it("texto do cliente e da secretária é escapado na tela (sem XSS)", async () => {
    await configurar();
    const s = await entrarComo(w, EMAIL_DONO_A);
    const id = await novaConversa(s);
    w.usar([texto('Resposta com <img src=x onerror="alert(2)"> e <b>negrito</b>')]);
    await enviar(s, id, "<script>alert(1)</script>");
    const g = await obter(s, `${URL_TESTAR}/${id}`);
    expect(g.body).not.toContain("<script>alert(1)</script>");
    expect(g.body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(g.body).not.toContain("<img src=x");
    expect(g.body).toContain("&lt;img src=x onerror=&quot;alert(2)&quot;&gt;");
    expect(g.body).not.toContain("<b>negrito</b>");
  });

  it("mensagem vazia e mensagem grande demais voltam com erro e sem chamar o modelo", async () => {
    await configurar();
    const s = await entrarComo(w, EMAIL_DONO_A);
    const id = await novaConversa(s);
    const vazia = await enviar(s, id, "   ");
    expect(vazia.statusCode).toBe(400);
    expect(vazia.body).toContain("Escreva uma mensagem.");
    const grande = await enviar(s, id, "x".repeat(4001));
    expect(grande.statusCode).toBe(400);
    expect(grande.body).toContain("Use no máximo 4.000 letras.");
    expect(w.modelo().pedidos).toHaveLength(0);
  });

  it("texto com caractere de controle é recusado pela porta (dado inválido) com 400", async () => {
    await configurar();
    const s = await entrarComo(w, EMAIL_DONO_A);
    const id = await novaConversa(s);
    const r = await enviar(s, id, "oi\u0007");
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain("Não foi possível enviar esta mensagem.");
    expect(w.modelo().pedidos).toHaveLength(0);
  });

  it("conversa que já passou de 24 horas não aceita mensagem e diz como seguir", async () => {
    await configurar();
    const s = await entrarComo(w, EMAIL_DONO_A);
    const velha = await inserirConversaDireta(w.db, empA, {
      telefone: telefoneTeste(3),
      horasAtras: -25,
    });
    const g = await obter(s, `${URL_TESTAR}/${velha}`);
    expect(g.statusCode).toBe(200);
    expect(g.body).toContain("Esta conversa de teste terminou");
    expect(g.body).not.toContain('name="texto"');
    const r = await enviar(s, velha, "oi");
    expect(r.statusCode).toBe(409);
    expect(w.modelo().pedidos).toHaveLength(0);
  });
});

describe("T2 conversa de outra empresa ou que não é de teste", () => {
  it("o dono da empresa B não alcança a conversa de teste da empresa A (404 em tudo, nada muda)", async () => {
    await configurar();
    await configurar(mundo.empB);
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const id = await novaConversa(dono);
    w.usar([texto("Olá!")]);
    await enviar(dono, id, "oi");
    const pedidosAntes = w.modelo().pedidos.length;

    const b = await entrarComo(w, EMAIL_DONO_B);
    const g = await obter(b, `${URL_TESTAR}/${id}`);
    expect(g.statusCode).toBe(404);
    expect(g.body).not.toContain("Olá!");
    expect((await enviar(b, id, "invasão")).statusCode).toBe(404);
    expect((await postarLogado(b, `${URL_TESTAR}/${id}/liberar`, {})).statusCode).toBe(404);
    expect(w.modelo().pedidos).toHaveLength(pedidosAntes);
    expect(await totalDeConversas(mundo.empB)).toBe(0);
    // A lista da empresa B não mostra a conversa da A.
    const lista = await obter(b, URL_TESTAR);
    expect(lista.body).not.toContain(id);
  });

  it("conversa de WhatsApp da mesma empresa não abre no simulador (404)", async () => {
    await configurar();
    const s = await entrarComo(w, EMAIL_DONO_A);
    const real = await inserirConversaDireta(w.db, empA, {
      telefone: telefoneReal(5),
      canal: "whatsapp",
    });
    expect((await obter(s, `${URL_TESTAR}/${real}`)).statusCode).toBe(404);
    expect((await enviar(s, real, "oi")).statusCode).toBe(404);
    expect((await postarLogado(s, `${URL_TESTAR}/${real}/liberar`, {})).statusCode).toBe(404);
    expect(w.modelo().pedidos).toHaveLength(0);
  });

  it("id que não é UUID ou não existe dá 404", async () => {
    await configurar();
    const s = await entrarComo(w, EMAIL_DONO_A);
    for (const id of ["nao-e-uuid", "00000000-0000-4000-8000-0000000000aa"]) {
      expect((await obter(s, `${URL_TESTAR}/${id}`)).statusCode, id).toBe(404);
      expect((await enviar(s, id, "oi")).statusCode, id).toBe(404);
    }
  });
});

describe("T2 turno em andamento, secretária calada e liberação", () => {
  it("se outro processo tem a vez, a mensagem é guardada e a tela avisa que ela ainda responde", async () => {
    await configurar();
    const s = await entrarComo(w, EMAIL_DONO_A);
    const id = await novaConversa(s);
    const vez = await w.s.conversas.pegarVez(empA, id);
    expect(vez).not.toBeNull();
    const r = await enviar(s, id, "oi, tem horário?");
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`${URL_TESTAR}/${id}?msg=respondendo`);
    const g = await obter(s, String(r.headers.location));
    expect(g.body).toContain("A secretária ainda está respondendo à mensagem anterior.");
    expect(w.modelo().pedidos).toHaveLength(0);
  });

  it("depois de chamar o dono a conversa fica 'precisa de você'; a secretária calada; liberar resolve o aviso", async () => {
    await configurar();
    const s = await entrarComo(w, EMAIL_DONO_A);
    const id = await novaConversa(s);
    w.usar([
      ferramenta("chamar_dono", { motivo: "desconto", resumo: "Cliente quer desconto." }),
      texto("O responsável vai continuar por aqui, em breve."),
    ]);
    await enviar(s, id, "tem desconto?");
    const g = await obter(s, `${URL_TESTAR}/${id}`);
    expect(g.body).toContain("Esta conversa precisa de você: O cliente pediu desconto.");
    expect(g.body).toContain("Liberar a secretária");

    // Calada: a mensagem é guardada, o modelo não é chamado.
    const calada = await enviar(s, id, "alô?");
    expect(calada.headers.location).toBe(`${URL_TESTAR}/${id}?msg=calada`);
    expect(w.modelo().restantes()).toBe(0);
    expect(w.modelo().pedidos).toHaveLength(2);
    expect((await obter(s, String(calada.headers.location))).body).toContain(
      "A secretária está esperando você e não vai responder.",
    );

    const lib = await postarLogado(s, `${URL_TESTAR}/${id}/liberar`, {});
    expect(lib.statusCode).toBe(303);
    expect(lib.headers.location).toBe(`${URL_TESTAR}/${id}?msg=liberada`);
    expect((await conversaNoBanco(empA, id))?.estado).toBe("ativa");
    const avisos = await avisosDe(w.db, empA);
    expect(avisos).toHaveLength(1);
    expect(avisos[0]?.resolvido_por).toBe(mundo.contaDonoA);
    const depois = await obter(s, String(lib.headers.location));
    expect(depois.body).toContain("Conversa liberada. A secretária volta a responder.");
    expect(depois.body).not.toContain("Liberar a secretária");
  });
});

describe("T3 custo no simulador: só para o administrador atuando", () => {
  async function conversaComCusto(s: ServidorDeTeste): Promise<string> {
    const id = await novaConversa(s);
    w.usar([texto("Olá!")]);
    await enviar(s, id, "oi");
    return id;
  }

  it("o dono não vê o bloco de custo", async () => {
    await configurar();
    const s = await entrarComo(w, EMAIL_DONO_A);
    const id = await conversaComCusto(s);
    const g = await obter(s, `${URL_TESTAR}/${id}`);
    expect(g.statusCode).toBe(200);
    expect(g.body).not.toContain("Custo desta conversa");
    expect(g.body).not.toContain("Tokens de entrada");
    expect(g.body).not.toContain("R$");
  });

  it("o administrador atuando vê modelo, chamadas, tokens e custo em reais com 4 casas", async () => {
    await configurar();
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const id = await conversaComCusto(dono);
    const { s } = await entrarComoAdminAtuando(w, empA);
    const g = await obter(s, `${URL_TESTAR}/${id}`);
    expect(g.statusCode).toBe(200);
    expect(g.body).toContain("Custo desta conversa");
    expect(g.body).toContain("claude-haiku-5-5");
    expect(g.body).toContain("Não subiu");
    expect(g.body).toMatch(/R\$ \d+,\d{4}/);
    expect(g.body).toContain("Tokens de entrada");
    expect(g.body).toContain("Chamadas ao modelo");
  });
});

describe("T6 log sem texto de conversa", () => {
  it("nada do que foi digitado, do resumo do aviso ou das informações do negócio vai ao log", async () => {
    const marcaInfo = "INFO-NEGOCIO-SIGILOSA-4821";
    const marcaCliente = "TEXTO-DO-CLIENTE-SIGILOSO-7732";
    const marcaResumo = "RESUMO-DO-AVISO-SIGILOSO-9054";
    const marcaResposta = "RESPOSTA-DA-SECRETARIA-SIGILOSA-1167";
    const s = await entrarComo(w, EMAIL_DONO_A);
    const cfg = await postarLogado(s, "/painel/secretaria", {
      nome_atendente: "Ana",
      tom: "informal",
      informar_precos: "sim",
      informacoes_negocio: marcaInfo,
    });
    expect(cfg.statusCode).toBe(303);
    const id = await novaConversa(s);
    w.usar([
      ferramenta("chamar_dono", { motivo: "outro", resumo: marcaResumo }),
      texto(marcaResposta),
    ]);
    await enviar(s, id, marcaCliente);
    await obter(s, `${URL_TESTAR}/${id}`);
    await obter(s, "/painel/secretaria/avisos");
    await postarLogado(s, `${URL_TESTAR}/${id}/liberar`, {});

    const log = w.servidor.logs.texto() + JSON.stringify(w.logsDoLaco);
    expect(log.length).toBeGreaterThan(100);
    for (const marca of [marcaInfo, marcaCliente, marcaResumo, marcaResposta]) {
      expect(log, marca).not.toContain(marca);
    }
    // A URL registrada leva só o id da conversa.
    expect(w.servidor.logs.texto()).toContain(`${URL_TESTAR}/${id}/mensagem`);
  });

  it("o logger do servidor censura os campos de texto da secretária, mesmo se alguém os registrar", async () => {
    const marca = "MARCA-CENSURADA-3381";
    w.servidor.app.log.info({
      texto: marca,
      mensagem: marca,
      resumo: marca,
      informacoes_negocio: marca,
      corpo: { texto: marca, informacoes_negocio: marca },
    });
    const log = w.servidor.logs.texto();
    expect(log).toContain("[removido]");
    expect(log).not.toContain(marca);
  });

  it("erro inesperado numa rota do simulador não escreve o texto digitado no log", async () => {
    await configurar();
    const s = await entrarComo(w, EMAIL_DONO_A);
    const id = await novaConversa(s);
    // Sem roteiro, o modelo falso lança erro: o laço trata, mas nunca registra o texto.
    w.usar([]);
    const marca = "TEXTO-QUE-NAO-PODE-VAZAR-5590";
    await enviar(s, id, marca);
    const log = w.servidor.logs.texto() + JSON.stringify(w.logsDoLaco);
    expect(log).not.toContain(marca);
  });
});

describe("T2 secretária desligada neste ambiente (sem chave da API)", () => {
  let off: AmbienteSecretariaWeb;
  let mundoOff: MundoWeb;

  beforeAll(async () => {
    off = await abrirAmbienteSecretariaWeb({ ligada: false });
  });
  afterAll(async () => {
    await fecharAmbienteSecretariaWeb(off);
  });
  beforeEach(async () => {
    await limparAmbienteSecretariaWeb(off);
    mundoOff = await montarMundoWeb(off);
    await off.s.config.salvarConfigSecretaria(mundoOff.empA, off.db.ator, {
      nomeAtendente: "Ana",
      tom: "informal",
      informarPrecos: true,
      informacoesNegocio: null,
    });
  });

  it("a tela de teste diz que a secretária está desligada e não oferece formulário", async () => {
    const s = await entrarComo(off, EMAIL_DONO_A);
    const g = await obter(s, URL_TESTAR);
    expect(g.statusCode).toBe(200);
    expect(g.body).toContain("A secretária está desligada neste ambiente.");
    expect(g.body).not.toContain("Nova conversa de teste");
    expect(g.body).not.toContain('name="texto"');
  });

  it("a configuração continua funcionando e avisa que está desligada", async () => {
    const s = await entrarComo(off, EMAIL_DONO_A);
    const g = await obter(s, "/painel/secretaria");
    expect(g.statusCode).toBe(200);
    expect(g.body).toContain("A secretária está desligada neste ambiente.");
  });

  it("POST de nova conversa e de mensagem não criam nada e voltam para a tela de teste", async () => {
    const s = await entrarComo(off, EMAIL_DONO_A);
    const nova = await postarLogado(s, `${URL_TESTAR}/nova`, {});
    expect(nova.statusCode).toBe(303);
    expect(nova.headers.location).toBe(URL_TESTAR);
    const velha = await inserirConversaDireta(off.db, mundoOff.empA, {
      telefone: telefoneTeste(4),
    });
    const msg = await postarLogado(s, `${URL_TESTAR}/${velha}/mensagem`, { texto: "oi" });
    expect(msg.statusCode).toBe(303);
    expect(msg.headers.location).toBe(URL_TESTAR);
  });
});

describe("T2 limite diário do simulador (429)", () => {
  let lim: AmbienteSecretariaWeb;
  let mundoLim: MundoWeb;

  beforeAll(async () => {
    lim = await abrirAmbienteSecretariaWeb({ env: { SECRETARIA_SIMULADOR_POR_DIA: "2" } });
  });
  afterAll(async () => {
    await fecharAmbienteSecretariaWeb(lim);
  });
  beforeEach(async () => {
    await limparAmbienteSecretariaWeb(lim);
    mundoLim = await montarMundoWeb(lim);
    await lim.s.config.salvarConfigSecretaria(mundoLim.empA, lim.db.ator, {
      nomeAtendente: "Ana",
      tom: "informal",
      informarPrecos: true,
      informacoesNegocio: null,
    });
  });

  it("passou do limite do dia: 429 com a explicação, a mensagem digitada fica na caixa e o modelo não é chamado", async () => {
    const s = await entrarComo(lim, EMAIL_DONO_A);
    const nova = await postarLogado(s, `${URL_TESTAR}/nova`, {});
    const id = String(nova.headers.location).split("/").pop() ?? "";
    lim.usar([texto("a"), texto("b")]);
    expect(
      (await postarLogado(s, `${URL_TESTAR}/${id}/mensagem`, { texto: "um" })).statusCode,
    ).toBe(303);
    expect(
      (await postarLogado(s, `${URL_TESTAR}/${id}/mensagem`, { texto: "dois" })).statusCode,
    ).toBe(303);
    const r = await postarLogado(s, `${URL_TESTAR}/${id}/mensagem`, { texto: "três mensagem" });
    expect(r.statusCode).toBe(429);
    expect(r.body).toContain("Você chegou ao limite de mensagens de teste de hoje (2).");
    expect(r.body).toContain("três mensagem");
    expect(lim.modelo().pedidos).toHaveLength(2);
  });
});

describe("T2 respostas do negócio no contexto do simulador (etapa 4, item 3)", () => {
  // Um ambiente com as respostas injetadas na porta de canal (como em produção): sem elas a porta não
  // tem bloco nenhum, e a comparação com a rota do simulador não diz nada.
  let c: AmbienteSecretariaWeb;
  let mundoC: MundoWeb;
  let pool: ReturnType<typeof criarPool>;

  beforeAll(async () => {
    pool = criarPool(urlAppTeste(), 2);
    c = await abrirAmbienteSecretariaWeb({
      respostas: criarRespostas({ comEmpresa: criarComEmpresa(pool), cofre: obterCofre() }),
    });
  });
  afterAll(async () => {
    await fecharAmbienteSecretariaWeb(c);
    await pool.end();
  });
  beforeEach(async () => {
    await limparAmbienteSecretariaWeb(c);
    mundoC = await montarMundoWeb(c);
  });

  it("com uma resposta ativa, o contexto da conversa aberta pela rota é igual ao da porta de canal e leva <respostas_do_negocio>", async () => {
    await c.s.config.salvarConfigSecretaria(mundoC.empA, c.db.ator, {
      nomeAtendente: "Ana",
      tom: "informal",
      informarPrecos: true,
      informacoesNegocio: "Atendemos de segunda a sábado.",
    });
    await semearResposta(c.db, mundoC.empA, mundoC.contaDonoA, {
      pergunta: "Tem estacionamento?",
      texto: "Temos estacionamento na rua de trás.",
    });
    const s = await entrarComo(c, EMAIL_DONO_A);
    const id = await novaConversa(s);
    c.usar([texto("Olá!")]);
    const r = await c.servidor.app.painel.secretaria?.receber({
      empresaId: mundoC.empA,
      canal: "simulador",
      telefone: telefoneTeste(9),
      texto: "oi",
    });
    expect(r?.situacao).toBe("respondida");
    const pela = await conversaNoBanco(mundoC.empA, id);
    const porta = await comoDono(c.db.dono, mundoC.empA, async (d) => {
      const q = await d.query<{ contexto_empresa: string }>(
        "SELECT contexto_empresa FROM public.conversas WHERE id <> $1",
        [id],
      );
      return q.rows[0];
    });
    expect(pela?.contexto_empresa).toContain("<respostas_do_negocio>");
    expect(pela?.contexto_empresa).toContain("Temos estacionamento na rua de trás.");
    expect(pela?.contexto_empresa).toBe(porta?.contexto_empresa);
  });
});
