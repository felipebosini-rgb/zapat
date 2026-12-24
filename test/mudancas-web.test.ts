import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarEntrevistaConfig } from "../src/db/entrevista.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import type { ItemMudanca } from "../src/dominio/mudancas.ts";
import { aguardarTarefasPosteriores } from "../src/web/contexto.ts";
import { paginaErro } from "../src/web/layout.ts";
import { formatarDiaHora } from "../src/web/rotas/agenda.ts";
import {
  lerCursor,
  NOTA_DO_AVISO_NA_LIGACAO,
  NOTA_DO_DESFAZER,
  TEXTO_HISTORICO_VAZIO,
  TEXTO_JA_ALTERADO,
  TEXTO_LISTA_CHEIA,
  TEXTO_MINIMO_INCOMPLETO,
  TEXTO_NOME_REPETIDO,
  TEXTO_PRECO_ZERADO,
  TEXTO_RESPOSTA_NAO_APAGADA,
  TEXTO_TEM_AGENDAMENTO,
  TEXTO_VERSAO_NOVA,
} from "../src/web/rotas/secretaria-historico.ts";
import { contaComSenha, novoNavegador, postarLogado } from "./ajudantes/acesso.ts";
import {
  cifradoDeTeste,
  comoDonoAtor,
  diaDeHoje,
  inserirAgendamento,
  semearServico,
  sp,
} from "./ajudantes/agenda.ts";
import { comoDono } from "./ajudantes/banco.ts";
import { forcarLigadaComoDono, ligarSecretaria } from "./ajudantes/ligar.ts";
import { texto } from "./ajudantes/modelo-falso.ts";
import {
  type AmbienteDonoWeb,
  abrirAmbienteDonoWeb,
  fecharAmbienteDonoWeb,
  limparAmbienteDonoWeb,
} from "./ajudantes/modo-dono-web.ts";
import {
  avisosDe,
  precoItem,
  semearMudanca,
  semearMudancasNoMesmoInstante,
} from "./ajudantes/mudancas.ts";
import { encherAte, lerResposta, semearResposta } from "./ajudantes/respostas.ts";
import {
  criarFuncionarioA,
  EMAIL_ADMIN,
  EMAIL_DONO_A,
  EMAIL_FUNCIONARIO_A,
  entrarComo,
  entrarComoAdminAtuando,
  type MundoWeb,
  montarMundoWeb,
} from "./ajudantes/secretaria-web.ts";
import { criarServidorDeTeste, obter, postarForm } from "./ajudantes/web.ts";

/**
 * Fatia 2.1c-1 (PR B, HW e AV-W): o histórico, o desfazer e a ligação do envio na web. Só o modelo
 * falso e o enviador falso; nenhuma chamada à API real.
 */

const URL_HISTORICO = "/painel/secretaria/historico";
const URL_DONO = "/painel/secretaria/dono";
const URL_DONO_MENSAGEM = "/painel/secretaria/dono/mensagem";
const CONFIG_OK = {
  nomeAtendente: "Ana",
  tom: "informal" as const,
  informarPrecos: true,
  informacoesNegocio: "Atendemos de segunda a sábado.",
};
const PAGINA_403 = paginaErro(403, "Acesso negado", "Você não tem permissão para ver esta página.");

let w: AmbienteDonoWeb;
let mundo: MundoWeb;

beforeAll(async () => {
  w = await abrirAmbienteDonoWeb();
});
afterAll(async () => {
  await fecharAmbienteDonoWeb(w);
});
beforeEach(async () => {
  await limparAmbienteDonoWeb(w);
  mundo = await montarMundoWeb(w);
});

async function configurar(empresa: EmpresaId): Promise<void> {
  const r = await w.s.config.salvarConfigSecretaria(empresa, w.db.ator, CONFIG_OK);
  expect(r.ok).toBe(true);
}

/** Uma consulta como dono do banco, com a empresa no contexto (FORCE RLS). */
async function consulta<T extends Record<string, unknown>>(
  empresa: EmpresaId,
  sql: string,
  valores: unknown[] = [],
): Promise<T[]> {
  return comoDono(w.db.dono, empresa, async (c) => {
    const { rows } = await c.query<T>(sql, valores);
    return rows;
  });
}

async function contar(empresa: EmpresaId, tabela: string): Promise<number> {
  const rows = await consulta<{ n: number }>(
    empresa,
    `SELECT count(*)::int AS n FROM public.${tabela}`,
  );
  return Number(rows[0]?.n);
}

async function precoDe(empresa: EmpresaId, servico: string): Promise<number> {
  const rows = await consulta<{ preco: number }>(
    empresa,
    "SELECT preco_centavos AS preco FROM public.servicos WHERE id = $1",
    [servico],
  );
  return Number(rows[0]?.preco);
}

/** Estado que o GET não pode mudar: mudanças, avisos (estado e tentativas), auditoria e preço. */
async function fotografia(empresa: EmpresaId, servico: string) {
  return {
    mudancas: await contar(empresa, "mudancas_config"),
    avisos: (
      await consulta<{ estado: string; tentativas: number }>(
        empresa,
        "SELECT estado, tentativas FROM public.avisos_email ORDER BY id",
      )
    ).map((l) => `${l.estado}/${l.tentativas}`),
    auditoria: await contar(empresa, "auditoria"),
    preco: await precoDe(empresa, servico),
  };
}

/** Id da mudança mais recente de uma empresa (origem do painel ou do desfazer). */
async function ultimaMudanca(
  empresa: EmpresaId,
  origem: "modo_dono" | "desfazer",
): Promise<string> {
  const rows = await consulta<{ id: string }>(
    empresa,
    "SELECT id FROM public.mudancas_config WHERE origem = $1 ORDER BY criado_em DESC, id DESC LIMIT 1",
    [origem],
  );
  return String(rows[0]?.id);
}

/** Mudança de preço 5000 para 5500 da empresa A (serviço "Corte" do mundo). */
async function mudancaDePreco(): Promise<string> {
  return semearMudanca(w.db, {
    empresa: mundo.empA,
    conta: mundo.contaDonoA,
    tipo: "mudar_preco",
    itens: [precoItem(mundo.m.servico, 5000, 5500)],
  });
}

const linkDesfazer = (id: string): string => `${URL_HISTORICO}/${id}/desfazer`;

/**
 * O item do histórico que traz essa variação de preço ("de … para …"). Lança se não achar, para o
 * teste não passar por ausência do item.
 */
function itemDeMudanca(corpo: string, de: string, para: string): string {
  const item = corpo
    .split("<p><strong>")
    .slice(1)
    .find((i) => i.includes(`de ${de} para ${para}`));
  if (item === undefined) {
    throw new Error(`nenhum item do histórico com "de ${de} para ${para}"`);
  }
  return item;
}

/** Instante de criação de uma mudança (lido do banco). */
async function criadoEm(id: string): Promise<Date> {
  const rows = await consulta<{ criado_em: Date }>(
    mundo.empA,
    "SELECT criado_em FROM public.mudancas_config WHERE id = $1",
    [id],
  );
  return rows[0]?.criado_em ?? new Date(0);
}

/** Células de cada linha de tabela, na ordem do HTML: um vetor por `<tr>` (confere coluna a coluna). */
function linhasDaTabela(corpo: string): string[][] {
  return [...corpo.matchAll(/<tr>(.*?)<\/tr>/gs)].map((tr) =>
    [...(tr[1] ?? "").matchAll(/<t[hd]>(.*?)<\/t[hd]>/gs)].map((c) => c[1] ?? ""),
  );
}

/**
 * Resposta da promessa, ou null se ela não chega em `ms`. É só uma guarda para o teste não ficar
 * pendurado quando a resposta espera o envio; não mede a duração de nada.
 */
function respostaEmAte<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let relogio: ReturnType<typeof setTimeout> | undefined;
  const guarda = new Promise<null>((r) => {
    relogio = setTimeout(() => r(null), ms);
  });
  return Promise.race([p, guarda]).finally(() => clearTimeout(relogio));
}

describe("AV-W: ligação do envio na web (PR B)", () => {
  it("AV-W1 a 1ª tentativa sai depois da resposta do Falar como dono: um e-mail ao dono A, e o segundo POST não manda outro", async () => {
    await configurar(mundo.empA);
    const id = await mudancaDePreco();
    const dono = await entrarComo(w, EMAIL_DONO_A);
    w.usar([texto("Olá!")]);
    const p = await postarLogado(dono, URL_DONO_MENSAGEM, { texto: "oi" });
    expect(p.statusCode).toBe(303);
    await aguardarTarefasPosteriores(w.servidor.app.painel);
    const enviados = w.servidor.enviador.para(EMAIL_DONO_A);
    expect(enviados).toHaveLength(1);
    expect(enviados[0]?.assunto).toBe("Mudança de preço ou desconto na sua secretária");
    expect(enviados[0]?.texto).toContain("https://painel.teste/painel/secretaria/historico");
    const [linha] = (await avisosDe(w.db, mundo.empA)).filter((l) => l.mudanca_id === id);
    expect(linha?.estado).toBe("enviado");
    w.usar([texto("Certo.")]);
    await postarLogado(dono, URL_DONO_MENSAGEM, { texto: "de novo" });
    await aguardarTarefasPosteriores(w.servidor.app.painel);
    expect(w.servidor.enviador.para(EMAIL_DONO_A)).toHaveLength(1);
  });

  it("AV-W2 POST com texto vazio (400): nenhuma tarefa agendada e nenhum e-mail", async () => {
    await configurar(mundo.empA);
    await mudancaDePreco();
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const p = await postarLogado(dono, URL_DONO_MENSAGEM, { texto: "   " });
    expect(p.statusCode).toBe(400);
    expect(w.servidor.app.painel.tarefasPosteriores.size).toBe(0);
    expect(w.servidor.enviador.enviados).toHaveLength(0);
  });

  it("AV-W3 o servidor recém-criado não envia sozinho; depois de fechar(), enviarDaEmpresa devolve zeros", async () => {
    await mudancaDePreco();
    const novo = await criarServidorDeTeste({ plataforma: w.web.plat });
    expect(novo.app.painel.avisos).toBeDefined();
    await new Promise((r) => setTimeout(r, 100));
    expect((await avisosDe(w.db, mundo.empA)).map((l) => l.tentativas)).toEqual([0]);
    await novo.fechar();
    expect(await novo.app.painel.avisos.enviarDaEmpresa(mundo.empA)).toEqual({
      enviados: 0,
      falhas: 0,
    });
    expect(novo.enviador.enviados).toHaveLength(0);
  });

  it("AV-W4 o 303 chega com o envio ainda travado: o envio sai depois da resposta (sem medir tempo)", async () => {
    await configurar(mundo.empA);
    await mudancaDePreco();
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const enviador = w.servidor.enviador;
    const original = enviador.enviar.bind(enviador);
    // O enviador trava numa promessa que só o teste solta, depois do 303. Não há relógio: a ordem é o que se prova.
    let soltar: () => void = () => {};
    const solto = new Promise<void>((r) => {
      soltar = r;
    });
    enviador.enviar = async (mensagem) => {
      await solto;
      return original(mensagem);
    };
    try {
      w.usar([texto("Olá!")]);
      // Se a resposta esperasse o envio, a promessa nunca resolveria antes de `soltar`: a guarda devolve null.
      const p = await respostaEmAte(postarLogado(dono, URL_DONO_MENSAGEM, { texto: "oi" }), 10_000);
      expect(p).not.toBeNull();
      expect(p?.statusCode).toBe(303);
      soltar();
      await aguardarTarefasPosteriores(w.servidor.app.painel);
      expect(enviador.para(EMAIL_DONO_A)).toHaveLength(1);
    } finally {
      soltar();
      enviador.enviar = original;
    }
  });
});

describe("HW: histórico e desfazer (PR B)", () => {
  it("HW-1 funcionário: 403 nas três rotas, com a mesma página de erro das outras telas; nada gravado", async () => {
    await criarFuncionarioA(w, mundo.empA);
    await mudancaDePreco();
    const id = await ultimaMudanca(mundo.empA, "modo_dono");
    const f = await entrarComo(w, EMAIL_FUNCIONARIO_A);
    const lista = await obter(f, URL_HISTORICO);
    const confirmacao = await obter(f, linkDesfazer(id));
    const post = await postarLogado(f, linkDesfazer(id), {});
    expect(lista.statusCode).toBe(403);
    expect(lista.body).toBe(PAGINA_403);
    expect(confirmacao.statusCode).toBe(403);
    expect(confirmacao.body).toBe(PAGINA_403);
    expect(post.statusCode).toBe(403);
    expect(await precoDe(mundo.empA, mundo.m.servico)).toBe(5500);
    expect(await contar(mundo.empA, "mudancas_config")).toBe(1);
  });

  it("HW-2 sem sessão vai para /entrar; administrador sem empresa em atuação vai para /admin (GET e POST)", async () => {
    const anonimo = novoNavegador(w.servidor);
    const sem = await obter(anonimo, URL_HISTORICO);
    expect(sem.statusCode).toBe(303);
    expect(sem.headers.location).toBe("/entrar");
    await contaComSenha(w.db.dono, { email: EMAIL_ADMIN, papel: "admin_axiordos", nome: "Admin" });
    const adm = await entrarComo(w, EMAIL_ADMIN);
    const g = await obter(adm, URL_HISTORICO);
    expect(g.statusCode).toBe(303);
    expect(g.headers.location).toBe("/admin");
    const p = await postarLogado(adm, linkDesfazer(randomUUID()), {});
    expect(p.statusCode).toBe(303);
    expect(p.headers.location).toBe("/admin");
  });

  it("HW-3 dono A vê a mudança: autor, dia e hora no fuso, as linhas (antes e depois na ordem) e o link de desfazer com o id", async () => {
    const id = await mudancaDePreco();
    const criado = (
      await consulta<{ criado_em: Date }>(
        mundo.empA,
        "SELECT criado_em FROM public.mudancas_config WHERE id = $1",
        [id],
      )
    )[0]?.criado_em;
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(dono, URL_HISTORICO);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Dona Ju");
    expect(r.body).toContain("<ul><li>Corte: preço: de R$ 50,00 para R$ 55,00</li></ul>");
    expect(r.body).toContain(formatarDiaHora(criado ?? new Date(0), "America/Sao_Paulo"));
    expect(r.body).toContain(`href="${linkDesfazer(id)}"`);
    // A lista do histórico não é numerada: não recomeça a cada página.
    expect(r.body).not.toContain("<ol>");
    // O selo é só da linha que desfaz outra (revisão 3, D2).
    expect(r.body).not.toContain("Desfez uma mudança");
  });

  it("HW-4 página vazia: o texto de vazio e nenhum link de mudanças mais antigas", async () => {
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(dono, URL_HISTORICO);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain(TEXTO_HISTORICO_VAZIO);
    expect(r.body).not.toContain("Mudanças mais antigas");
  });

  it("HW-5 mudança da empresa B vista pelo dono A: fora da lista, 404 nos dois passos, e nada muda em B", async () => {
    const servicoB = await semearServico(w.db, mundo.empB);
    const idB = await semearMudanca(w.db, {
      empresa: mundo.empB,
      conta: mundo.contaDonoB,
      tipo: "mudar_preco",
      itens: [precoItem(servicoB, 5000, 5500)],
    });
    const antesMudancas = await contar(mundo.empB, "mudancas_config");
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const lista = await obter(dono, URL_HISTORICO);
    expect(lista.body).not.toContain(idB);
    expect((await obter(dono, linkDesfazer(idB))).statusCode).toBe(404);
    expect((await postarLogado(dono, linkDesfazer(idB), {})).statusCode).toBe(404);
    expect(await precoDe(mundo.empB, servicoB)).toBe(5500);
    expect(await contar(mundo.empB, "mudancas_config")).toBe(antesMudancas);
  });

  it("HW-6 ids tortos e inexistentes: 404 no GET e no POST", async () => {
    const dono = await entrarComo(w, EMAIL_DONO_A);
    for (const id of ["abc", randomUUID()]) {
      expect((await obter(dono, linkDesfazer(id))).statusCode).toBe(404);
      expect((await postarLogado(dono, linkDesfazer(id), {})).statusCode).toBe(404);
    }
  });

  it("HW-7 POST sem _csrf e POST com Origin de fora: 403, preço igual e uma linha no histórico", async () => {
    const id = await mudancaDePreco();
    const dono = await entrarComo(w, EMAIL_DONO_A);
    expect((await postarForm(dono, linkDesfazer(id), {})).statusCode).toBe(403);
    const deFora = await postarLogado(
      dono,
      linkDesfazer(id),
      {},
      { origin: "https://mau.exemplo" },
    );
    expect(deFora.statusCode).toBe(403);
    expect(await precoDe(mundo.empA, mundo.m.servico)).toBe(5500);
    expect(await contar(mundo.empA, "mudancas_config")).toBe(1);
  });

  it("HW-8 o GET nunca grava: contagens, avisos, auditoria e preço iguais antes e depois de todos os GET", async () => {
    await mudancaDePreco();
    const id = await ultimaMudanca(mundo.empA, "modo_dono");
    const antes = await fotografia(mundo.empA, mundo.m.servico);
    const dono = await entrarComo(w, EMAIL_DONO_A);
    await obter(dono, URL_HISTORICO);
    await obter(dono, `${URL_HISTORICO}?c=${Date.now()}_${randomUUID()}`);
    await obter(dono, `${URL_HISTORICO}?ok=desfeita&aviso=ja_desfeita`);
    await obter(dono, linkDesfazer(id));
    expect(await fotografia(mundo.empA, mundo.m.servico)).toEqual(antes);
  });

  it("HW-9 desfazer: a confirmação mostra o que volta; o POST volta o preço e a lista mostra a desfeita, sem link e sem aviso novo", async () => {
    const id = await mudancaDePreco();
    const avisosAntes = (await avisosDe(w.db, mundo.empA)).length;
    const criado = await criadoEm(id);
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const g = await obter(dono, linkDesfazer(id));
    expect(g.body).toContain(
      `<strong>Dona Ju</strong>, ${formatarDiaHora(criado, "America/Sao_Paulo")}`,
    );
    expect(g.body).toContain('<table class="ax-tabela">');
    // A linha que volta: o que está agora é R$ 55,00 e volta para R$ 50,00, nessas colunas.
    expect(linhasDaTabela(g.body)).toEqual(
      expect.arrayContaining([
        ["Item", "Como está pela mudança", "Volta para"],
        ["Corte: preço", "R$ 55,00", "R$ 50,00"],
      ]),
    );
    expect(g.body).toContain(NOTA_DO_DESFAZER);
    const p = await postarLogado(dono, linkDesfazer(id), {});
    expect(p.statusCode).toBe(303);
    expect(p.headers.location).toBe(`${URL_HISTORICO}?ok=desfeita`);
    expect(await precoDe(mundo.empA, mundo.m.servico)).toBe(5000);
    expect(await contar(mundo.empA, "mudancas_config")).toBe(2);
    const lista = await obter(dono, `${URL_HISTORICO}?ok=desfeita`);
    expect(lista.body).toContain("Mudança desfeita.");
    expect(lista.body).toContain("Desfeita em");
    expect(lista.body).toContain('<span class="ax-selo vazado">Desfez uma mudança</span>');
    expect(lista.body).not.toMatch(/\/desfazer"/);
    expect((await avisosDe(w.db, mundo.empA)).length).toBe(avisosAntes);
  });

  it("HW-10 o segundo desfazer é recusado com a mensagem de já desfeita; nenhuma linha a mais; a confirmação mostra a hora do desfazer", async () => {
    const id = await mudancaDePreco();
    // O criado_em da mudança recua duas horas (como HW-26): sem isso, a hora da mudança e a do desfazer caem no mesmo minuto.
    await comoDonoAtor(w.db.dono, mundo.empA, mundo.contaDonoA, async (c) => {
      await c.query(
        "UPDATE public.mudancas_config SET criado_em = now() - interval '2 hours' WHERE id = $1",
        [id],
      );
    });
    const dono = await entrarComo(w, EMAIL_DONO_A);
    await postarLogado(dono, linkDesfazer(id), {});
    const p = await postarLogado(dono, linkDesfazer(id), {});
    expect(p.statusCode).toBe(303);
    expect(p.headers.location).toBe(`${URL_HISTORICO}?aviso=ja_desfeita`);
    const lista = await obter(dono, `${URL_HISTORICO}?aviso=ja_desfeita`);
    expect(lista.body).toContain("Esta mudança já foi desfeita.");
    expect(await precoDe(mundo.empA, mundo.m.servico)).toBe(5000);
    expect(await contar(mundo.empA, "mudancas_config")).toBe(2);
    const confirmacao = await obter(dono, linkDesfazer(id));
    expect(confirmacao.body).not.toContain(`action="${linkDesfazer(id)}"`);
    const desfeita = await criadoEm(await ultimaMudanca(mundo.empA, "desfazer"));
    const daMudanca = await criadoEm(id);
    expect(formatarDiaHora(desfeita, "America/Sao_Paulo")).not.toBe(
      formatarDiaHora(daMudanca, "America/Sao_Paulo"),
    );
    expect(confirmacao.body).toContain(
      `Esta mudança já foi desfeita em ${formatarDiaHora(desfeita, "America/Sao_Paulo")}.`,
    );
  });

  it("HW-11 desfazer de um desfazer: recusado; a confirmação dele não tem formulário", async () => {
    const id = await mudancaDePreco();
    const dono = await entrarComo(w, EMAIL_DONO_A);
    await postarLogado(dono, linkDesfazer(id), {});
    const idDesfazer = await ultimaMudanca(mundo.empA, "desfazer");
    const p = await postarLogado(dono, linkDesfazer(idDesfazer), {});
    expect(p.statusCode).toBe(303);
    expect(p.headers.location).toBe(`${URL_HISTORICO}?aviso=nao_e_mudanca`);
    const g = await obter(dono, linkDesfazer(idDesfazer));
    expect(g.body).not.toContain(`action="${linkDesfazer(idDesfazer)}"`);
    expect(g.body).toContain("Um desfazer não pode ser desfeito.");
  });

  it("HW-12 ja_alterado: o painel mexeu no preço; 409, a tabela do atual e sem formulário; nada gravado", async () => {
    const id = await mudancaDePreco();
    await comoDonoAtor(w.db.dono, mundo.empA, mundo.contaDonoA, async (c) => {
      await c.query("UPDATE public.servicos SET preco_centavos = 6000 WHERE id = $1", [
        mundo.m.servico,
      ]);
    });
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const p = await postarLogado(dono, linkDesfazer(id), {});
    expect(p.statusCode).toBe(409);
    expect(p.body).toContain(TEXTO_JA_ALTERADO);
    // "Como a mudança deixou" é R$ 55,00 e "Como está agora" é R$ 60,00: nessa ordem de coluna.
    expect(linhasDaTabela(p.body)).toEqual(
      expect.arrayContaining([
        ["Item", "Como a mudança deixou", "Como está agora"],
        ["Corte: preço", "R$ 55,00", "R$ 60,00"],
      ]),
    );
    expect(p.body).not.toContain(`action="${linkDesfazer(id)}"`);
    expect(await precoDe(mundo.empA, mundo.m.servico)).toBe(6000);
    expect(await contar(mundo.empA, "mudancas_config")).toBe(1);
  });

  it("HW-13 preco_zerado: 409 com o texto próprio; o preço fica em 5500 e há uma linha", async () => {
    await comoDonoAtor(w.db.dono, mundo.empA, mundo.contaDonoA, async (c) => {
      await c.query("UPDATE public.servicos SET preco_centavos = 0 WHERE id = $1", [
        mundo.m.servico,
      ]);
    });
    const id = await semearMudanca(w.db, {
      empresa: mundo.empA,
      conta: mundo.contaDonoA,
      tipo: "mudar_preco",
      itens: [precoItem(mundo.m.servico, 0, 5500)],
    });
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const p = await postarLogado(dono, linkDesfazer(id), {});
    expect(p.statusCode).toBe(409);
    expect(p.body).toContain(TEXTO_PRECO_ZERADO);
    expect(p.body).not.toContain(`action="${linkDesfazer(id)}"`);
    expect(await precoDe(mundo.empA, mundo.m.servico)).toBe(5500);
    expect(await contar(mundo.empA, "mudancas_config")).toBe(1);
  });

  it("HW-14 nome_repetido: 409 com o texto próprio; nada gravado", async () => {
    const id = await semearMudanca(w.db, {
      empresa: mundo.empA,
      conta: mundo.contaDonoA,
      tipo: "mudar_servico",
      itens: [
        {
          alvo: "servico",
          id: mundo.m.servico,
          nome: "Corte",
          antes: { nome: "Corte" },
          depois: { nome: "Corte masculino" },
        },
      ],
    });
    await semearServico(w.db, mundo.empA, { nome: "Corte" });
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const p = await postarLogado(dono, linkDesfazer(id), {});
    expect(p.statusCode).toBe(409);
    expect(p.body).toContain(TEXTO_NOME_REPETIDO);
    const nomes = await consulta<{ nome: string }>(
      mundo.empA,
      "SELECT nome FROM public.servicos WHERE id = $1",
      [mundo.m.servico],
    );
    expect(nomes[0]?.nome).toBe("Corte masculino");
    expect(await contar(mundo.empA, "mudancas_config")).toBe(1);
  });

  it("HW-15 os três textos de recusa não sugerem tentar de novo depois do ajuste", () => {
    for (const t of [TEXTO_JA_ALTERADO, TEXTO_PRECO_ZERADO, TEXTO_NOME_REPETIDO]) {
      expect(t).not.toMatch(/desfa[cç]a de novo|tente de novo|tente novamente|depois desfaz/i);
    }
  });

  it("HW-16 51 mudanças no mesmo instante: página 1 com 50 e o link de mais antigas; página 2 com 1 e sem link", async () => {
    await semearMudancasNoMesmoInstante(w.db, {
      empresa: mundo.empA,
      conta: mundo.contaDonoA,
      quantidade: 51,
    });
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const p1 = await obter(dono, URL_HISTORICO);
    const ids1 = [
      ...p1.body.matchAll(/href="\/painel\/secretaria\/historico\/([0-9a-f-]{36})\/desfazer"/g),
    ].map((m) => m[1]);
    expect(ids1).toHaveLength(50);
    const maisAntigas = /href="(\/painel\/secretaria\/historico\?c=[^"]+)"/.exec(p1.body)?.[1];
    expect(maisAntigas).toBeDefined();
    expect(p1.body).toContain("Mudanças mais antigas");
    const p2 = await obter(dono, maisAntigas ?? URL_HISTORICO);
    const ids2 = [
      ...p2.body.matchAll(/href="\/painel\/secretaria\/historico\/([0-9a-f-]{36})\/desfazer"/g),
    ].map((m) => m[1]);
    expect(ids2).toHaveLength(1);
    expect(p2.body).not.toContain("Mudanças mais antigas");
    expect(new Set([...ids1, ...ids2]).size).toBe(51);
  });

  it("HW-17 cursor inválido: 200 e a primeira página em todos os casos", async () => {
    await semearMudancasNoMesmoInstante(w.db, {
      empresa: mundo.empA,
      conta: mundo.contaDonoA,
      quantidade: 3,
    });
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const base = await obter(dono, URL_HISTORICO);
    const primeiro = /href="\/painel\/secretaria\/historico\/([0-9a-f-]{36})\/desfazer"/.exec(
      base.body,
    )?.[1];
    expect(primeiro).toBeDefined();
    const invalidos = [
      "c=abc",
      "c=",
      "c=123",
      "c=123_nao-uuid",
      `c=99999999999999999999_${randomUUID()}`,
      `c=-5_${randomUUID()}`,
      "c=a&c=b",
    ];
    for (const q of invalidos) {
      const r = await obter(dono, `${URL_HISTORICO}?${q}`);
      expect(r.statusCode, q).toBe(200);
      const achou = /href="\/painel\/secretaria\/historico\/([0-9a-f-]{36})\/desfazer"/.exec(
        r.body,
      )?.[1];
      expect(achou, q).toBe(primeiro);
    }
  });

  it("HW-18 lerCursor lê o instante e o uuid em minúsculas", () => {
    const upper = "ABCDEF12-3456-4789-8ABC-DEF012345678";
    expect(lerCursor(`1798977600000_${upper}`)).toEqual({
      criadoEm: new Date(1798977600000),
      id: upper.toLowerCase(),
    });
    expect(new Date(1798977600000).toISOString()).toBe("2027-01-03T12:00:00.000Z");
    expect(lerCursor([`1_${randomUUID()}`])).toBeNull();
  });

  it("HW-19 cursor válido mais antigo que tudo: 200, sem mudança e sem erro", async () => {
    await mudancaDePreco();
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(dono, `${URL_HISTORICO}?c=1000_${randomUUID()}`);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain(TEXTO_HISTORICO_VAZIO);
  });

  it("HW-20 situação do e-mail: enviado, pendente, falhou e nenhum texto na mudança sem dinheiro", async () => {
    await mudancaDePreco();
    await w.servidor.app.painel.avisos.enviarDaEmpresa(mundo.empA);
    // Cada mudança parte do preço que a anterior deixou (5500, depois 6000).
    await semearMudanca(w.db, {
      empresa: mundo.empA,
      conta: mundo.contaDonoA,
      tipo: "mudar_preco",
      itens: [precoItem(mundo.m.servico, 5500, 6000)],
    });
    const falhouId = await semearMudanca(w.db, {
      empresa: mundo.empA,
      conta: mundo.contaDonoA,
      tipo: "mudar_preco",
      itens: [precoItem(mundo.m.servico, 6000, 6500)],
    });
    await comoDonoAtor(w.db.dono, mundo.empA, mundo.contaDonoA, async (c) => {
      await c.query(
        "UPDATE public.avisos_email SET estado = 'falhou', erro = 'falha_envio' WHERE mudanca_id = $1",
        [falhouId],
      );
    });
    await semearMudanca(w.db, {
      empresa: mundo.empA,
      conta: mundo.contaDonoA,
      tipo: "mudar_servico",
      itens: [
        {
          alvo: "servico",
          id: mundo.m.servico,
          nome: "Corte",
          antes: { duracaoMin: 30 },
          depois: { duracaoMin: 45 },
        },
      ],
    });
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(dono, URL_HISTORICO);
    expect(r.body).toContain("E-mail de aviso enviado.");
    expect(r.body).toContain(
      "E-mail de aviso ainda não enviado para 1 de 1 dono. O sistema continua tentando.",
    );
    expect(r.body).toContain(
      "Não conseguimos confirmar o envio do e-mail de aviso para 1 de 1 dono.",
    );
    expect(r.body.match(/e-mail de aviso/gi)).toHaveLength(3);
  });

  it("HW-21 nome de serviço com marcação: escapado na lista e na confirmação", async () => {
    const id = await semearMudanca(w.db, {
      empresa: mundo.empA,
      conta: mundo.contaDonoA,
      tipo: "mudar_servico",
      itens: [
        {
          alvo: "servico",
          id: mundo.m.servico,
          nome: "Corte",
          antes: { nome: "Corte" },
          depois: { nome: "<script>alert(1)</script>" },
        },
      ],
    });
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const lista = await obter(dono, URL_HISTORICO);
    const confirmacao = await obter(dono, linkDesfazer(id));
    for (const r of [lista, confirmacao]) {
      expect(r.body).not.toContain("<script>alert(1)");
      expect(r.body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    }
  });

  it("HW-22 administrador atuando vê a lista e desfaz: o desfazer sai com o autor Axiordos e o id dele", async () => {
    const id = await mudancaDePreco();
    const adm = await entrarComoAdminAtuando(w, mundo.empA);
    const lista = await obter(adm.s, URL_HISTORICO);
    expect(lista.statusCode).toBe(200);
    const p = await postarLogado(adm.s, linkDesfazer(id), {});
    expect(p.statusCode).toBe(303);
    const desfazer = await consulta<{ autor_nome: string; conta_id: string }>(
      mundo.empA,
      "SELECT autor_nome, conta_id FROM public.mudancas_config WHERE origem = 'desfazer'",
    );
    expect(desfazer).toEqual([{ autor_nome: "Axiordos", conta_id: adm.contaId }]);
    const original = await consulta<{ autor_nome: string }>(
      mundo.empA,
      "SELECT autor_nome FROM public.mudancas_config WHERE id = $1",
      [id],
    );
    expect(original[0]?.autor_nome).toBe("Dona Ju");
  });

  it("HW-23 as páginas Secretária e Falar como dono levam ao histórico; o menu não muda", async () => {
    await configurar(mundo.empA);
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const secretaria = await obter(dono, "/painel/secretaria");
    const falar = await obter(dono, URL_DONO);
    expect(secretaria.body).toContain(`href="${URL_HISTORICO}"`);
    expect(falar.body).toContain(`href="${URL_HISTORICO}"`);
  });

  it("HW-24 o endereço de e-mail do dono não aparece em nenhuma página do histórico", async () => {
    const id = await mudancaDePreco();
    const dono = await entrarComo(w, EMAIL_DONO_A);
    for (const url of [URL_HISTORICO, linkDesfazer(id)]) {
      const r = await obter(dono, url);
      expect(r.body).not.toContain(EMAIL_DONO_A);
    }
  });

  it("HW-25 a data da lista e da confirmação segue o fuso da empresa (America/Manaus, uma hora a menos que São Paulo)", async () => {
    const id = await mudancaDePreco();
    await comoDonoAtor(w.db.dono, mundo.empA, mundo.contaDonoA, async (c) => {
      await c.query("UPDATE public.empresas SET fuso_horario = 'America/Manaus' WHERE id = $1", [
        mundo.empA,
      ]);
    });
    const criado = await criadoEm(id);
    const data = formatarDiaHora(criado, "America/Manaus");
    expect(data).not.toBe(formatarDiaHora(criado, "America/Sao_Paulo"));
    const dono = await entrarComo(w, EMAIL_DONO_A);
    expect((await obter(dono, URL_HISTORICO)).body).toContain(data);
    expect((await obter(dono, linkDesfazer(id))).body).toContain(data);
  });

  it("HW-26 'Desfeita em' mostra a hora do desfazer, não a da mudança", async () => {
    const id = await mudancaDePreco();
    // O criado_em da mudança recua duas horas: a hora da mudança e a do desfazer ficam diferentes.
    await comoDonoAtor(w.db.dono, mundo.empA, mundo.contaDonoA, async (c) => {
      await c.query(
        "UPDATE public.mudancas_config SET criado_em = now() - interval '2 hours' WHERE id = $1",
        [id],
      );
    });
    const dono = await entrarComo(w, EMAIL_DONO_A);
    expect((await postarLogado(dono, linkDesfazer(id), {})).statusCode).toBe(303);
    const doDesfazer = await criadoEm(await ultimaMudanca(mundo.empA, "desfazer"));
    const daMudanca = await criadoEm(id);
    expect(formatarDiaHora(doDesfazer, "America/Sao_Paulo")).not.toBe(
      formatarDiaHora(daMudanca, "America/Sao_Paulo"),
    );
    const lista = await obter(dono, `${URL_HISTORICO}?ok=desfeita`);
    expect(lista.body).toContain(
      `Desfeita em ${formatarDiaHora(doDesfazer, "America/Sao_Paulo")}.`,
    );
    expect(lista.body).not.toContain(
      `Desfeita em ${formatarDiaHora(daMudanca, "America/Sao_Paulo")}.`,
    );
  });
});

describe("EH-W: a leitura tolerante, a entrevista e os textos novos na web (etapa 2)", () => {
  /** Uma mudança que esta versão não lê (tipo fora da lista), gravada como dono do banco. */
  async function semearDeVersaoNova(): Promise<string> {
    const origem = await semearMudanca(w.db, {
      empresa: mundo.empA,
      conta: mundo.contaDonoA,
      tipo: "mudar_preco",
      itens: [precoItem(mundo.m.servico, 5000, 5500)],
    });
    return comoDonoAtor(w.db.dono, mundo.empA, mundo.contaDonoA, async (c) => {
      // Só para semear (como EM-U1 e semearMudancasNoMesmoInstante): o gatilho e o CHECK de tipo
      // saem nesta transação e voltam com NOT VALID; a linha nova fica como numa versão mais nova.
      const { rows: conv } = await c.query<{ conversa_dono_id: string }>(
        `SELECT a.conversa_dono_id FROM public.mudancas_config m
           JOIN public.acoes_dono a ON a.id = m.acao_id WHERE m.id = $1`,
        [origem],
      );
      await c.query("ALTER TABLE public.mudancas_config DISABLE TRIGGER mudancas_config_2_valida");
      await c.query(
        "ALTER TABLE public.mudancas_config DROP CONSTRAINT mudancas_config_tipo_valido",
      );
      await c.query(
        `UPDATE public.acoes_dono SET estado = 'interrompida', resolvida_em = now()
          WHERE conversa_dono_id = $1 AND estado IN ('aberta', 'executando')`,
        [conv[0]?.conversa_dono_id],
      );
      const { rows: acao } = await c.query<{ id: string }>(
        `INSERT INTO public.acoes_dono (empresa_id, conversa_dono_id, conta_id, tipo, dados, resumo, seq_resumo)
         VALUES ($1, $2, $3, 'mudar_atendimento', $4, $5, 900001) RETURNING id`,
        [
          mundo.empA,
          conv[0]?.conversa_dono_id,
          mundo.contaDonoA,
          cifradoDeTeste(mundo.empA, "acoes_dono.dados", "{}"),
          cifradoDeTeste(mundo.empA, "acoes_dono.resumo", "do futuro"),
        ],
      );
      await c.query("UPDATE public.acoes_dono SET estado = 'executando' WHERE id = $1", [
        acao[0]?.id,
      ]);
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO public.mudancas_config
           (empresa_id, origem, acao_id, conta_id, autor_nome, tipo, itens, dinheiro, resumo)
         VALUES ($1, 'modo_dono', $2, $3, 'Dona Ju', 'mudar_do_futuro', '[{"alvo":"nada"}]'::jsonb, false, 'do futuro')
         RETURNING id`,
        [mundo.empA, acao[0]?.id, mundo.contaDonoA],
      );
      await c.query(
        `ALTER TABLE public.mudancas_config ADD CONSTRAINT mudancas_config_tipo_valido CHECK (tipo IN (
           'mudar_preco', 'criar_servico', 'mudar_servico', 'mudar_horario',
           'mudar_desconto', 'mudar_informacao', 'mudar_atendimento',
           'criar_servicos', 'mudar_equipe', 'mudar_perguntas', 'ligar_secretaria',
           'guardar_resposta', 'mudar_resposta')) NOT VALID`,
      );
      await c.query("ALTER TABLE public.mudancas_config ENABLE TRIGGER mudancas_config_2_valida");
      return String(rows[0]?.id);
    });
  }

  it("EH-W1 os quatro textos novos têm o texto exato do briefing", () => {
    expect(TEXTO_TEM_AGENDAMENTO).toBe(
      "Não dá para desfazer: esse profissional tem atendimento marcado. Nada foi alterado. Remarque ou cancele os atendimentos dele na Agenda e tente de novo.",
    );
    expect(TEXTO_MINIMO_INCOMPLETO).toBe(
      "Não dá para ligar de novo: ainda falta completar o básico. Nada foi alterado. Veja o que falta em Secretária, no painel.",
    );
    expect(TEXTO_VERSAO_NOVA).toBe("Mudança de uma versão mais nova do sistema.");
    expect(NOTA_DO_AVISO_NA_LIGACAO).toBe("Vai no e-mail de quando você ligar a secretária.");
  });

  it("EH-W2 mudança de uma versão mais nova: a lista mostra o texto e nenhum link; a confirmação e o POST (409) mostram o mesmo texto, sem formulário nem tabela; funcionário segue com 403", async () => {
    const id = await semearDeVersaoNova();
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const lista = await obter(dono, URL_HISTORICO);
    expect(lista.statusCode).toBe(200);
    expect(lista.body).toContain(TEXTO_VERSAO_NOVA);
    expect(lista.body).not.toContain(linkDesfazer(id));
    const confirmacao = await obter(dono, linkDesfazer(id));
    expect(confirmacao.statusCode).toBe(200);
    expect(confirmacao.body).toContain(TEXTO_VERSAO_NOVA);
    expect(confirmacao.body).not.toContain(`action="${linkDesfazer(id)}"`);
    expect(confirmacao.body).not.toContain("<table");
    const post = await postarLogado(dono, linkDesfazer(id), {});
    expect(post.statusCode).toBe(409);
    expect(post.body).toContain(TEXTO_VERSAO_NOVA);
    expect(post.body).not.toContain(`action="${linkDesfazer(id)}"`);
    expect(await contar(mundo.empA, "mudancas_config")).toBe(2);

    await criarFuncionarioA(w, mundo.empA);
    const f = await entrarComo(w, EMAIL_FUNCIONARIO_A);
    expect((await obter(f, linkDesfazer(id))).statusCode).toBe(403);
  });

  it("EH-W3 desfazer profissional criado com atendimento futuro: 409 com o texto próprio, sem formulário; o profissional segue ativo", async () => {
    const bia = randomUUID();
    const id = await semearMudanca(w.db, {
      empresa: mundo.empA,
      conta: mundo.contaDonoA,
      tipo: "mudar_equipe",
      itens: [
        {
          alvo: "profissional",
          id: bia,
          nome: "Bia",
          antes: null,
          depois: { nome: "Bia", servicos: [{ id: mundo.m.servico, nome: "Corte" }] },
        },
      ],
    });
    await inserirAgendamento(w.db, {
      empresa: mundo.empA,
      profissional: bia,
      servico: mundo.m.servico,
      inicio: sp(diaDeHoje(3), "10:00"),
      fim: sp(diaDeHoje(3), "10:30"),
    });
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const p = await postarLogado(dono, linkDesfazer(id), {});
    expect(p.statusCode).toBe(409);
    expect(p.body).toContain(TEXTO_TEM_AGENDAMENTO);
    expect(p.body).not.toContain(`action="${linkDesfazer(id)}"`);
    const ativo = await consulta<{ ativo: boolean }>(
      mundo.empA,
      "SELECT ativo FROM public.profissionais WHERE id = $1",
      [bia],
    );
    expect(ativo).toEqual([{ ativo: true }]);
  });

  it("EH-W4 desligar e desfazer sem o mínimo: 409 com o texto de ligar de novo, sem formulário; segue desligada", async () => {
    await configurar(mundo.empA);
    await forcarLigadaComoDono(w.db, mundo.empA);
    const id = await semearMudanca(w.db, {
      empresa: mundo.empA,
      conta: mundo.contaDonoA,
      tipo: "ligar_secretaria",
      itens: [{ alvo: "secretaria", antes: { ligada: true }, depois: { ligada: false } }],
    });
    await comoDonoAtor(w.db.dono, mundo.empA, mundo.contaDonoA, async (c) => {
      await c.query("UPDATE public.servicos SET ativo = false WHERE id = $1", [mundo.m.servico]);
    });
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const p = await postarLogado(dono, linkDesfazer(id), {});
    expect(p.statusCode).toBe(409);
    expect(p.body).toContain(TEXTO_MINIMO_INCOMPLETO);
    expect(p.body).not.toContain(`action="${linkDesfazer(id)}"`);
    const ligada = await consulta<{ ligada: boolean }>(
      mundo.empA,
      "SELECT ligada FROM public.secretaria_config WHERE empresa_id = $1",
      [mundo.empA],
    );
    expect(ligada).toEqual([{ ligada: false }]);
  });

  it("EH-W5 nota do e-mail na lista: antes de ligar 'Vai no e-mail…'; depois de ligar 'Primeira ligação:' com o estado do aviso (na fila, depois enviado)", async () => {
    await configurar(mundo.empA);
    await criarEntrevistaConfig({ comEmpresa: w.db.comEmpresa }).iniciar(
      mundo.empA,
      mundo.contaDonoA,
      "barbearia",
    );
    await mudancaDePreco();
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const antes = await obter(dono, URL_HISTORICO);
    expect(antes.body).toContain(NOTA_DO_AVISO_NA_LIGACAO);
    expect(antes.body).not.toContain("Primeira ligação:");

    await ligarSecretaria(w.db, mundo.empA);
    const naFila = await obter(dono, URL_HISTORICO);
    expect(naFila.body).toMatch(
      /Primeira ligação: E-mail de aviso ainda não enviado para 1 de 1 dono\. O sistema continua tentando\./,
    );
    expect(naFila.body).not.toContain(NOTA_DO_AVISO_NA_LIGACAO);

    await w.servidor.app.painel.avisos.enviarDaEmpresa(mundo.empA);
    const enviado = await obter(dono, URL_HISTORICO);
    expect(enviado.body).toContain("Primeira ligação: E-mail de aviso enviado.");
  });

  it("EH-W7 (revisão 1, C9) mudança que não ficou para a ligação (sem entrevista): a lista não mostra a nota 'Vai no e-mail…'", async () => {
    await configurar(mundo.empA);
    await mudancaDePreco();
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(dono, URL_HISTORICO);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("<li>");
    expect(r.body).not.toContain(NOTA_DO_AVISO_NA_LIGACAO);
  });

  it("EH-W8 (revisão 1, C10) mudança de dinheiro desfeita antes de ligar não mostra a nota; a que segue feita mostra", async () => {
    await configurar(mundo.empA);
    await criarEntrevistaConfig({ comEmpresa: w.db.comEmpresa }).iniciar(
      mundo.empA,
      mundo.contaDonoA,
      "barbearia",
    );
    await mudancaDePreco();
    const desfeita = await semearMudanca(w.db, {
      empresa: mundo.empA,
      conta: mundo.contaDonoA,
      tipo: "mudar_preco",
      itens: [precoItem(mundo.m.servico, 5500, 6000)],
    });
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const antes = await obter(dono, URL_HISTORICO);
    expect(antes.body.split(NOTA_DO_AVISO_NA_LIGACAO).length - 1).toBe(2);

    const p = await postarLogado(dono, linkDesfazer(desfeita), {});
    expect(p.statusCode).toBe(303);
    const depois = await obter(dono, URL_HISTORICO);
    expect(depois.body.split("Desfeita em ").length - 1).toBe(1);
    expect(depois.body.split(NOTA_DO_AVISO_NA_LIGACAO).length - 1).toBe(1);
  });

  // Entrevista em andamento, com duas mudanças de dinheiro: a de 50 para 55 fica; a de 55 para 60
  // é a que o teste desfaz (ou não). Devolve o id da de 55 para 60.
  async function entrevistaComDuasMudancas(): Promise<string> {
    await configurar(mundo.empA);
    await criarEntrevistaConfig({ comEmpresa: w.db.comEmpresa }).iniciar(
      mundo.empA,
      mundo.contaDonoA,
      "barbearia",
    );
    await mudancaDePreco();
    return semearMudanca(w.db, {
      empresa: mundo.empA,
      conta: mundo.contaDonoA,
      tipo: "mudar_preco",
      itens: [precoItem(mundo.m.servico, 5500, 6000)],
    });
  }

  it("EH-W9a (revisão 2, achado 3) desfeita e nunca ligada: sem nota; a que segue feita mantém 'Vai no e-mail…'", async () => {
    const id = await entrevistaComDuasMudancas();
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const p = await postarLogado(dono, linkDesfazer(id), {});
    expect(p.statusCode).toBe(303);
    const lista = await obter(dono, URL_HISTORICO);
    const desfeita = itemDeMudanca(lista.body, "R$ 55,00", "R$ 60,00");
    expect(desfeita).toContain("Desfeita em");
    expect(desfeita).not.toContain(NOTA_DO_AVISO_NA_LIGACAO);
    expect(desfeita).not.toContain("Primeira ligação:");
    expect(itemDeMudanca(lista.body, "R$ 50,00", "R$ 55,00")).toContain(NOTA_DO_AVISO_NA_LIGACAO);
  });

  it("EH-W9b (revisão 2, achado 3) desfeita antes de ligar e depois ligada: a desfeita não tem nota; a que segue mostra 'Primeira ligação:'", async () => {
    const id = await entrevistaComDuasMudancas();
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const p = await postarLogado(dono, linkDesfazer(id), {});
    expect(p.statusCode).toBe(303);
    await ligarSecretaria(w.db, mundo.empA);
    const lista = await obter(dono, URL_HISTORICO);
    const desfeita = itemDeMudanca(lista.body, "R$ 55,00", "R$ 60,00");
    expect(desfeita).toContain("Desfeita em");
    expect(desfeita).not.toContain("Primeira ligação:");
    expect(desfeita).not.toContain(NOTA_DO_AVISO_NA_LIGACAO);
    expect(itemDeMudanca(lista.body, "R$ 50,00", "R$ 55,00")).toMatch(
      /Primeira ligação: E-mail de aviso ainda não enviado para 1 de 1 dono\. O sistema continua tentando\./,
    );
  });

  it("EH-W9c (revisão 2, achado 3) ligada e depois desfeita: a desfeita mantém a nota com o estado do aviso (na fila, depois enviado)", async () => {
    const id = await entrevistaComDuasMudancas();
    await ligarSecretaria(w.db, mundo.empA);
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const p = await postarLogado(dono, linkDesfazer(id), {});
    expect(p.statusCode).toBe(303);
    const naFila = await obter(dono, URL_HISTORICO);
    const desfeitaNaFila = itemDeMudanca(naFila.body, "R$ 55,00", "R$ 60,00");
    expect(desfeitaNaFila).toContain("Desfeita em");
    expect(desfeitaNaFila).toMatch(
      /Primeira ligação: E-mail de aviso ainda não enviado para 1 de 1 dono\. O sistema continua tentando\./,
    );
    expect(desfeitaNaFila).not.toContain(NOTA_DO_AVISO_NA_LIGACAO);

    await w.servidor.app.painel.avisos.enviarDaEmpresa(mundo.empA);
    const enviado = await obter(dono, URL_HISTORICO);
    expect(itemDeMudanca(enviado.body, "R$ 55,00", "R$ 60,00")).toContain(
      "Primeira ligação: E-mail de aviso enviado.",
    );
  });

  it("EH-W9d (revisão 2, achado 3) não desfeita: a nota fica antes e depois de ligar", async () => {
    await entrevistaComDuasMudancas();
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const antes = await obter(dono, URL_HISTORICO);
    expect(antes.body.split(NOTA_DO_AVISO_NA_LIGACAO).length - 1).toBe(2);

    await ligarSecretaria(w.db, mundo.empA);
    const depois = await obter(dono, URL_HISTORICO);
    expect(depois.body.split(NOTA_DO_AVISO_NA_LIGACAO).length - 1).toBe(0);
    expect(itemDeMudanca(depois.body, "R$ 50,00", "R$ 55,00")).toMatch(/Primeira ligação: /);
    expect(itemDeMudanca(depois.body, "R$ 55,00", "R$ 60,00")).toMatch(/Primeira ligação: /);
  });

  it("EH-W6 nome de profissional com marcação: escapado na lista", async () => {
    await semearMudanca(w.db, {
      empresa: mundo.empA,
      conta: mundo.contaDonoA,
      tipo: "mudar_equipe",
      itens: [
        {
          alvo: "profissional",
          id: randomUUID(),
          nome: "<b>Bia</b>",
          antes: null,
          depois: { nome: "<b>Bia</b>", servicos: [{ id: mundo.m.servico, nome: "Corte" }] },
        },
      ],
    });
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(dono, URL_HISTORICO);
    expect(r.body).toContain("&lt;b&gt;Bia&lt;/b&gt;");
    expect(r.body).not.toContain("<b>Bia</b>");
  });
});

describe("RE-W: desfazer uma desativação com a lista cheia (etapa 2)", () => {
  it("RE-W1 409 com o texto da lista cheia, sem formulário; a resposta segue desativada e a mudança sem desfazer", async () => {
    const resposta = await semearResposta(w.db, mundo.empA, mundo.contaDonoA, {
      pergunta: "Aceita pix?",
      texto: "Sim.",
    });
    // Desativar a resposta (a mudança que o histórico desfaz) e encher a lista com outras ativas.
    const mudanca = await semearMudanca(w.db, {
      empresa: mundo.empA,
      conta: mundo.contaDonoA,
      tipo: "mudar_resposta",
      itens: [
        {
          alvo: "resposta",
          id: resposta,
          nome: "Aceita pix?",
          antes: { ativa: true },
          depois: { ativa: false },
        },
      ],
      resumo: "Resposta desativada",
    });
    await encherAte(w.db, mundo.empA, mundo.contaDonoA, 4000);

    const dono = await entrarComo(w, EMAIL_DONO_A);
    const p = await postarLogado(dono, linkDesfazer(mudanca), {});
    expect(p.statusCode).toBe(409);
    expect(p.body).toContain(TEXTO_LISTA_CHEIA);
    expect(p.body).not.toContain(`action="${linkDesfazer(mudanca)}"`);
    expect(await lerResposta(w.db, mundo.empA, resposta)).toMatchObject({ ativa: false });
    expect(await contar(mundo.empA, "mudancas_config")).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------
// Rodada 2 da etapa 1 (PR C): a nota do desfazer de resposta guardada, e as linhas das respostas
// ---------------------------------------------------------------------------------------------

const PERGUNTA_HIST = "Tem estacionamento?";
const TEXTO_HIST = "Temos, ao lado.";

/** Item de criar resposta (antes nulo), como o "sim" de `guardar_resposta` grava. */
const criarResposta = (id: string): ItemMudanca =>
  ({
    alvo: "resposta",
    id,
    nome: PERGUNTA_HIST,
    antes: null,
    depois: { pergunta: PERGUNTA_HIST, texto: TEXTO_HIST },
  }) as ItemMudanca;

describe("HR: a nota do desfazer de resposta guardada e as linhas do histórico (PR C, etapa 1)", () => {
  it("HR-1 desfazer de guardar_resposta: a nota 'Se o cliente recebeu a mensagem, ela não é apagada.' aparece junto do formulário", async () => {
    const mudanca = await semearMudanca(w.db, {
      empresa: mundo.empA,
      conta: mundo.contaDonoA,
      tipo: "guardar_resposta",
      itens: [criarResposta(randomUUID())],
      resumo: "Resposta nova",
    });
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const g = await obter(dono, linkDesfazer(mudanca));
    expect(g.statusCode).toBe(200);
    expect(g.body).toContain(`action="${linkDesfazer(mudanca)}"`);
    expect(g.body).toContain(`<p class="ax-nota">${TEXTO_RESPOSTA_NAO_APAGADA}</p>`);
    // Texto fixo (PR C, correção 1, C6): com a janela fechada o cliente não recebeu, então a nota diz "se".
    expect(TEXTO_RESPOSTA_NAO_APAGADA).toBe("Se o cliente recebeu a mensagem, ela não é apagada.");
    expect(g.body).toContain("Se o cliente recebeu a mensagem, ela não é apagada.");
    // A página mostra a linha da resposta: desfazer a criação é desativar (volta para desativada).
    expect(linhasDaTabela(g.body).some((l) => (l[0] ?? "").includes("situação"))).toBe(true);
  });

  it("HR-2 desativar (mudar_resposta): o formulário sai e a nota não aparece", async () => {
    const resposta = await semearResposta(w.db, mundo.empA, mundo.contaDonoA, {
      pergunta: PERGUNTA_HIST,
      texto: TEXTO_HIST,
    });
    const mudanca = await semearMudanca(w.db, {
      empresa: mundo.empA,
      conta: mundo.contaDonoA,
      tipo: "mudar_resposta",
      itens: [
        {
          alvo: "resposta",
          id: resposta,
          nome: PERGUNTA_HIST,
          antes: { ativa: true },
          depois: { ativa: false },
        } as ItemMudanca,
      ],
      resumo: "Resposta desativada",
    });
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const g = await obter(dono, linkDesfazer(mudanca));
    expect(g.statusCode).toBe(200);
    expect(g.body).toContain(`action="${linkDesfazer(mudanca)}"`);
    expect(g.body).not.toContain(TEXTO_RESPOSTA_NAO_APAGADA);
    // A tabela da página traz a linha de situação da resposta.
    expect(linhasDaTabela(g.body).some((l) => (l[0] ?? "").includes("situação"))).toBe(true);
  });

  it("HR-3 mudança de preço: a nota não aparece, mas o formulário segue", async () => {
    const mudanca = await mudancaDePreco();
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const g = await obter(dono, linkDesfazer(mudanca));
    expect(g.body).toContain(`action="${linkDesfazer(mudanca)}"`);
    expect(g.body).not.toContain(TEXTO_RESPOSTA_NAO_APAGADA);
  });

  it("HR-4 guardar_resposta já desfeita: a confirmação diz que foi desfeita, sem nota e sem formulário", async () => {
    const mudanca = await semearMudanca(w.db, {
      empresa: mundo.empA,
      conta: mundo.contaDonoA,
      tipo: "guardar_resposta",
      itens: [criarResposta(randomUUID())],
      resumo: "Resposta nova",
    });
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const p = await postarLogado(dono, linkDesfazer(mudanca), {});
    expect(p.statusCode).toBe(303);
    const g = await obter(dono, linkDesfazer(mudanca));
    expect(g.body).toContain("Esta mudança já foi desfeita em");
    expect(g.body).not.toContain(TEXTO_RESPOSTA_NAO_APAGADA);
    expect(g.body).not.toContain(`action="${linkDesfazer(mudanca)}"`);
  });

  it("HR-5 a lista mostra as linhas dos três tipos, e a nota do desfazer não aparece na lista", async () => {
    await semearMudanca(w.db, {
      empresa: mundo.empA,
      conta: mundo.contaDonoA,
      tipo: "guardar_resposta",
      itens: [criarResposta(randomUUID())],
      resumo: "Resposta nova",
    });
    const resposta = await semearResposta(w.db, mundo.empA, mundo.contaDonoA, {
      pergunta: "Aceita Pix?",
      texto: "Aceitamos Pix.",
    });
    await semearMudanca(w.db, {
      empresa: mundo.empA,
      conta: mundo.contaDonoA,
      tipo: "mudar_resposta",
      itens: [
        {
          alvo: "resposta",
          id: resposta,
          nome: "Aceita Pix?",
          antes: { ativa: true },
          depois: { ativa: false },
        } as ItemMudanca,
      ],
      resumo: "Resposta desativada",
    });
    await mudancaDePreco();
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const lista = await obter(dono, URL_HISTORICO);
    expect(lista.statusCode).toBe(200);
    expect(lista.body).toContain(
      `Resposta nova: ${PERGUNTA_HIST}: de não existia para ${TEXTO_HIST}`,
    );
    expect(lista.body).toContain("situação: de ativa para desativada");
    expect(lista.body).toContain("Corte: preço: de R$ 50,00 para R$ 55,00");
    expect(lista.body).not.toContain(TEXTO_RESPOSTA_NAO_APAGADA);
  });
});
