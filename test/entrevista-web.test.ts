import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { lerConfigSecretaria } from "../src/config.ts";
import { criarEntrevistaConfig } from "../src/db/entrevista.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import { parseContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  type Entrevista,
  type EstadoDoBloco,
  perguntaDoBloco,
  TEXTO_ABERTURA,
} from "../src/dominio/entrevista.ts";
import { RAMOS, ROTULO_DO_RAMO } from "../src/dominio/ramos.ts";
import type { LacoDono } from "../src/modo-dono/laco-dono.ts";
import {
  conversaAberta,
  LINK_DO_BLOCO,
  primeiraMaiuscula,
  ROTULO_CONTINUAR,
  ROTULO_CONVERSAR,
  ramoDoFormulario,
  situacaoDoBloco,
  TEXTO_CONVERSA_ABERTA,
  TEXTO_CONVERSA_CONCLUIDA,
  TEXTO_CONVERSA_NO_LIMITE,
  TEXTO_DE_COMECAR,
  TEXTO_RAMO_OBRIGATORIO,
} from "../src/web/rotas/secretaria-comecar.ts";
import { TEXTO_LGPD_DONO } from "../src/web/rotas/secretaria-dono.ts";
import { TEXTO_DESLIGADA } from "../src/web/secretaria-comum.ts";
import {
  contaComSenha,
  entrarComSucesso,
  novoNavegador,
  postarLogado,
} from "./ajudantes/acesso.ts";
import { comoDono, criarEmpresa } from "./ajudantes/banco.ts";
import {
  type AmbienteDonoWeb,
  abrirAmbienteDonoWeb,
  fecharAmbienteDonoWeb,
  limparAmbienteDonoWeb,
} from "./ajudantes/modo-dono-web.ts";
import {
  criarFuncionarioA,
  EMAIL_DONO_A,
  EMAIL_DONO_B,
  EMAIL_FUNCIONARIO_A,
  entrarComo,
  type MundoWeb,
  montarMundoWeb,
} from "./ajudantes/secretaria-web.ts";
import {
  criarServidorDeTeste,
  extrairCsrf,
  obter,
  postarForm,
  type ServidorDeTeste,
} from "./ajudantes/web.ts";

/**
 * Corrida (EW26): a próxima leitura da entrevista volta vazia, como se a outra aba ainda não a
 * tivesse criado. Só vale quando armada; fora disso, a leitura é a de verdade.
 */
const corrida = vi.hoisted(() => ({ proximaLeituraVazia: false }));
vi.mock("../src/db/entrevista.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/db/entrevista.ts")>();
  return {
    ...real,
    ler: async (empresaId: EmpresaId) => {
      if (corrida.proximaLeituraVazia) {
        corrida.proximaLeituraVazia = false;
        return null;
      }
      return real.ler(empresaId);
    },
  };
});

/**
 * A página "Começar" (fatia 2.1c-2, PR C, etapa 3; prefixo EW): o GET que só lê, o POST que abre a
 * conversa, as recusas, os papéis e o CSRF, a separação entre empresas, a tela do dono sem nome, e
 * os links do início. Modelo falso; nenhuma chamada à API real.
 */

const URL_COMECAR = "/painel/secretaria/comecar";
const URL_DONO = "/painel/secretaria/dono";
const EMAIL_VAZIA = "vazia@a.test";
const EMAIL_DONO_LIMITE = "limite@a.test";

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

/** Uma empresa sem nada (sem configuração, serviço, horário nem equipe) e o dono dela. */
async function empresaVazia(email = EMAIL_VAZIA): Promise<{ empresa: EmpresaId; conta: ContaId }> {
  const empresa = await criarEmpresa(w.db.dono, "Barbearia Vazia");
  const conta = parseContaId(
    await contaComSenha(w.db.dono, {
      email,
      empresaId: empresa,
      papel: "dono",
      nome: "Dono Vazio",
    }),
  );
  return { empresa, conta };
}

/** As linhas da entrevista da empresa, lidas com a RLS dela (o dono do banco também tem RLS). */
async function linhasDaEntrevista(
  empresa: EmpresaId,
): Promise<{ ramo: string | null; situacao: string; iniciada_por: string; iniciada_em: Date }[]> {
  return comoDono(w.db.dono, empresa, async (c) => {
    const { rows } = await c.query<{
      ramo: string | null;
      situacao: string;
      iniciada_por: string;
      iniciada_em: Date;
    }>("SELECT ramo, situacao, iniciada_por, iniciada_em FROM public.entrevista_config");
    return rows;
  });
}

async function contarConversasDoDono(empresa: EmpresaId): Promise<number> {
  return comoDono(w.db.dono, empresa, async (c) => {
    const { rows } = await c.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM public.conversas_dono",
    );
    return rows[0]?.n ?? -1;
  });
}

/** O bloco "O que ela precisa saber": só a lista dos assuntos (o cartão da ligação tem outras listas). */
function listaDosAssuntos(corpo: string): string {
  const m = /O que ela precisa saber<\/h2>([\s\S]*?)<\/section>/.exec(corpo);
  return m?.[1] ?? "";
}

/** A situação de um assunto, como aparece na lista ("Nome</a>: falta"). */
function situacaoNaPagina(corpo: string, rotulo: string): string | undefined {
  const m = new RegExp(`>${rotulo}</a>: ([a-zéê]+)</li>`).exec(listaDosAssuntos(corpo));
  return m?.[1];
}

/** Envia um formulário com o mesmo valor repetido (lista no corpo), com o CSRF da própria página. */
async function postarComLista(
  s: ServidorDeTeste,
  url: string,
  pares: readonly (readonly [string, string])[],
): Promise<{ statusCode: number; body: string; headers: Record<string, unknown> }> {
  const csrf = extrairCsrf((await obter(s, URL_COMECAR)).body);
  const corpo = [...pares, ["_csrf", csrf]]
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
  const cookie = s.cookies.cabecalho();
  const r = await s.app.inject({
    method: "POST",
    url,
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...(cookie ? { cookie } : {}),
      origin: s.config.painelUrlBase,
      "sec-fetch-site": "same-origin",
    },
    payload: corpo,
  });
  return { statusCode: r.statusCode, body: r.body, headers: r.headers };
}

// ---------------------------------------------------------------------------------------------
// Funções puras da página
// ---------------------------------------------------------------------------------------------

describe("EW funções da página (puras)", () => {
  const estado = (obrigatorio: boolean, pronto: boolean): EstadoDoBloco => ({
    bloco: "nome",
    obrigatorio,
    pronto,
  });

  it("EW1 a situação: obrigatório pronto ou falta; opcional visto ou opcional", () => {
    expect(situacaoDoBloco(estado(true, true))).toBe("pronto");
    expect(situacaoDoBloco(estado(true, false))).toBe("falta");
    expect(situacaoDoBloco(estado(false, true))).toBe("visto");
    expect(situacaoDoBloco(estado(false, false))).toBe("opcional");
  });

  it("EW2 a conversa abre sem entrevista ou em andamento sem teto; fecha com teto ou concluída", () => {
    const base: Entrevista = {
      ramo: "salao",
      situacao: "em_andamento",
      resolvidos: [],
      ofertasDeLigar: 0,
      tetoEm: null,
      iniciadaPor: "teste",
      iniciadaEm: new Date(0),
    };
    expect(conversaAberta(null)).toBe(true);
    expect(conversaAberta(base)).toBe(true);
    expect(conversaAberta({ ...base, tetoEm: new Date(0) })).toBe(false);
    expect(conversaAberta({ ...base, situacao: "concluida" })).toBe(false);
    expect(conversaAberta({ ...base, situacao: "concluida", tetoEm: new Date(0) })).toBe(false);
  });

  it("EW3 o ramo do formulário: só um dos quatro; lista, vazio, maiúsculas e outro valor não valem", () => {
    for (const r of RAMOS) {
      expect(ramoDoFormulario(r)).toBe(r);
    }
    for (const ruim of ["", "padaria", "Barbearia", " salao", "salao,oficina"]) {
      expect(ramoDoFormulario(ruim)).toBeNull();
    }
  });

  it("EW4 a primeira letra vai para maiúscula, sem mexer no resto", () => {
    expect(primeiraMaiuscula("nome")).toBe("Nome");
    expect(primeiraMaiuscula("serviços")).toBe("Serviços");
    expect(primeiraMaiuscula("endereço e pagamento")).toBe("Endereço e pagamento");
    expect(primeiraMaiuscula("")).toBe("");
  });
});

// ---------------------------------------------------------------------------------------------
// GET: só lê
// ---------------------------------------------------------------------------------------------

describe("EW o GET da página", () => {
  it("EW5 empresa vazia, sem entrevista: 200, 4 ramos sem marcação, 4 falta e 4 opcional; nada gravado", async () => {
    const { empresa, conta } = await empresaVazia();
    expect(conta).toBeTruthy();
    const dono = await entrarComo(w, EMAIL_VAZIA);
    const r = await obter(dono, URL_COMECAR);
    expect(r.statusCode).toBe(200);
    for (const rotulo of Object.values(ROTULO_DO_RAMO)) {
      expect(r.body).toContain(`<span>${rotulo}</span>`);
    }
    expect(r.body).not.toMatch(/type="radio" name="ramo"[^>]*checked/);
    expect(r.body).toContain(ROTULO_CONVERSAR);
    const assuntos = listaDosAssuntos(r.body);
    expect((assuntos.match(/: falta<\/li>/g) ?? []).length).toBe(4);
    expect((assuntos.match(/: opcional<\/li>/g) ?? []).length).toBe(4);
    expect(await linhasDaEntrevista(empresa)).toHaveLength(0);
    expect(await contarConversasDoDono(empresa)).toBe(0);
    expect(w.modelo().pedidos).toHaveLength(0);
  });

  it("EW6 com ramo escolhido e endereço resolvido: ramo marcado, endereço visto, botão de continuar", async () => {
    const { empresa, conta } = await empresaVazia();
    const ent = criarEntrevistaConfig({ comEmpresa: w.db.comEmpresa });
    await ent.iniciar(empresa, conta, "barbearia");
    await ent.resolver(empresa, conta, "contato");
    const dono = await entrarComo(w, EMAIL_VAZIA);
    const r = await obter(dono, URL_COMECAR);
    expect(r.body).toMatch(/value="barbearia"[^>]*checked/);
    expect(situacaoNaPagina(r.body, "Endereço e pagamento")).toBe("visto");
    expect(r.body).toContain(ROTULO_CONTINUAR);
    expect(r.body).not.toContain(ROTULO_CONVERSAR);
  });

  it("EW7 com o teto: o texto do limite, o link Falar como dono e nenhum formulário", async () => {
    const { empresa, conta } = await empresaVazia();
    const ent = criarEntrevistaConfig({ comEmpresa: w.db.comEmpresa });
    await ent.iniciar(empresa, conta, "oficina");
    await ent.marcarTeto(empresa, conta);
    const dono = await entrarComo(w, EMAIL_VAZIA);
    const r = await obter(dono, URL_COMECAR);
    expect(r.body).toContain(TEXTO_CONVERSA_NO_LIMITE);
    expect(r.body).toContain(`<a href="${URL_DONO}">Falar como dono</a>`);
    expect(r.body).not.toContain(`action="${URL_COMECAR}"`);
    expect(r.body).not.toContain(TEXTO_CONVERSA_ABERTA);
  });

  it("EW8 concluída: o texto de concluída, o link Falar como dono e nenhum formulário", async () => {
    const { empresa, conta } = await empresaVazia();
    const ent = criarEntrevistaConfig({ comEmpresa: w.db.comEmpresa });
    await ent.iniciar(empresa, conta, "outro");
    await ent.concluir(empresa, conta);
    const dono = await entrarComo(w, EMAIL_VAZIA);
    const r = await obter(dono, URL_COMECAR);
    expect(r.body).toContain(TEXTO_CONVERSA_CONCLUIDA);
    expect(r.body).toContain(`<a href="${URL_DONO}">Falar como dono</a>`);
    expect(r.body).not.toContain(`action="${URL_COMECAR}"`);
  });

  it("EW9 a lista dos oito assuntos, cada um com o link da tela que o resolve", async () => {
    await empresaVazia();
    const dono = await entrarComo(w, EMAIL_VAZIA);
    const r = await obter(dono, URL_COMECAR);
    const rotulos: Record<string, string> = {
      nome: "Nome",
      servicos: "Serviços",
      horarios: "Horários",
      equipe: "Equipe",
      contato: "Endereço e pagamento",
      politicas: "Políticas",
      descontos: "Orçamento e desconto",
      perguntas: "Perguntas frequentes",
    };
    for (const bloco of Object.keys(LINK_DO_BLOCO) as (keyof typeof LINK_DO_BLOCO)[]) {
      expect(listaDosAssuntos(r.body)).toContain(
        `<li><a href="${LINK_DO_BLOCO[bloco]}">${rotulos[bloco]}</a>:`,
      );
    }
    expect(LINK_DO_BLOCO.descontos).toBe("/painel/orcamentos/regras");
    expect(LINK_DO_BLOCO.equipe).toBe("/painel/profissionais");
  });

  it("EW10 o texto da conversa é o do plano e a LGPD aparece abaixo do formulário", async () => {
    await empresaVazia();
    const dono = await entrarComo(w, EMAIL_VAZIA);
    const r = await obter(dono, URL_COMECAR);
    expect(r.body).toContain(TEXTO_CONVERSA_ABERTA);
    expect(TEXTO_CONVERSA_ABERTA).toBe(
      "Eu pergunto um assunto por vez e você responde como no WhatsApp. Nada muda sem o seu sim.",
    );
    expect(r.body).toContain(TEXTO_LGPD_DONO);
    expect(r.body).toContain("Qual é o seu ramo?");
  });

  it("EW11 com o Modo Dono desligado no ambiente: o texto de desligada, sem formulário, e o resto da página", async () => {
    const d = await abrirAmbienteDonoWeb({ ligado: false });
    try {
      await limparAmbienteDonoWeb(d);
      await empresaVazia("desligado@a.test");
      const dono = await entrarComo(d, "desligado@a.test");
      const r = await obter(dono, URL_COMECAR);
      expect(r.statusCode).toBe(200);
      expect(r.body).toContain(TEXTO_DESLIGADA);
      expect(r.body).not.toContain(`action="${URL_COMECAR}"`);
      expect(r.body).toContain("O que ela precisa saber");
      expect(r.body).toContain("Configurar a secretária");
    } finally {
      await fecharAmbienteDonoWeb(d);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// POST: abre a conversa, com as recusas
// ---------------------------------------------------------------------------------------------

describe("EW o POST da página", () => {
  it("EW12 empresa vazia com oficina: 303 para a tela do dono; entrevista com o ramo e a conta da sessão; a abertura e a pergunta do nome; nenhuma chamada ao modelo", async () => {
    const { empresa, conta } = await empresaVazia();
    const dono = await entrarComo(w, EMAIL_VAZIA);
    const r = await postarLogado(dono, URL_COMECAR, { ramo: "oficina" });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(URL_DONO);
    const linhas = await linhasDaEntrevista(empresa);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({ ramo: "oficina", situacao: "em_andamento" });
    expect(linhas[0]?.iniciada_por).toBe(conta);
    const tela = await obter(dono, URL_DONO);
    expect(tela.statusCode).toBe(200);
    expect(tela.body).toContain(TEXTO_ABERTURA);
    expect(tela.body).toContain(perguntaDoBloco("nome", "oficina"));
    expect(w.modelo().pedidos).toHaveLength(0);
  });

  it("EW13 POST de novo com salão: o ramo troca e continua uma linha só; mesmo ramo não grava nada", async () => {
    const { empresa } = await empresaVazia();
    const dono = await entrarComo(w, EMAIL_VAZIA);
    await postarLogado(dono, URL_COMECAR, { ramo: "oficina" });
    const antes = await linhasDaEntrevista(empresa);
    await postarLogado(dono, URL_COMECAR, { ramo: "salao" });
    const depois = await linhasDaEntrevista(empresa);
    expect(depois).toHaveLength(1);
    expect(depois[0]?.ramo).toBe("salao");
    expect(depois[0]?.iniciada_em).toEqual(antes[0]?.iniciada_em);
    await postarLogado(dono, URL_COMECAR, { ramo: "salao" });
    const mesmo = await linhasDaEntrevista(empresa);
    expect(mesmo).toHaveLength(1);
    expect(mesmo[0]?.ramo).toBe("salao");
  });

  it("EW14 sem ramo, com padaria e com dois ramos: 400 com o erro no campo; nada gravado", async () => {
    const { empresa } = await empresaVazia();
    const dono = await entrarComo(w, EMAIL_VAZIA);
    const semRamo = await postarLogado(dono, URL_COMECAR, {});
    expect(semRamo.statusCode).toBe(400);
    expect(semRamo.body).toContain(TEXTO_RAMO_OBRIGATORIO);
    const padaria = await postarLogado(dono, URL_COMECAR, { ramo: "padaria" });
    expect(padaria.statusCode).toBe(400);
    expect(padaria.body).toContain(TEXTO_RAMO_OBRIGATORIO);
    const doisRamos = await postarComLista(dono, URL_COMECAR, [
      ["ramo", "barbearia"],
      ["ramo", "salao"],
    ]);
    expect(doisRamos.statusCode).toBe(400);
    expect(doisRamos.body).toContain(TEXTO_RAMO_OBRIGATORIO);
    expect(await linhasDaEntrevista(empresa)).toHaveLength(0);
    expect(w.modelo().pedidos).toHaveLength(0);
  });

  it("EW15 depois do teto: 303 para a página, ramo que não muda, nada enviado", async () => {
    const { empresa, conta } = await empresaVazia();
    const ent = criarEntrevistaConfig({ comEmpresa: w.db.comEmpresa });
    await ent.iniciar(empresa, conta, "barbearia");
    await ent.marcarTeto(empresa, conta);
    const dono = await entrarComo(w, EMAIL_VAZIA);
    const r = await postarLogado(dono, URL_COMECAR, { ramo: "oficina" });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(URL_COMECAR);
    const linhas = await linhasDaEntrevista(empresa);
    expect(linhas[0]?.ramo).toBe("barbearia");
    expect(await contarConversasDoDono(empresa)).toBe(0);
    expect(w.modelo().pedidos).toHaveLength(0);
  });

  it("EW16 concluída: 303 para a página, nada gravado e nada enviado", async () => {
    const { empresa, conta } = await empresaVazia();
    const ent = criarEntrevistaConfig({ comEmpresa: w.db.comEmpresa });
    await ent.iniciar(empresa, conta, "barbearia");
    await ent.concluir(empresa, conta);
    const dono = await entrarComo(w, EMAIL_VAZIA);
    const r = await postarLogado(dono, URL_COMECAR, { ramo: "salao" });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(URL_COMECAR);
    expect((await linhasDaEntrevista(empresa))[0]?.ramo).toBe("barbearia");
    expect(await contarConversasDoDono(empresa)).toBe(0);
    expect(w.modelo().pedidos).toHaveLength(0);
  });

  it("EW17 o POST leva 'Quero configurar' ao laço: a conversa do dono existe depois da abertura", async () => {
    const { empresa } = await empresaVazia();
    const dono = await entrarComo(w, EMAIL_VAZIA);
    await postarLogado(dono, URL_COMECAR, { ramo: "barbearia" });
    expect(await contarConversasDoDono(empresa)).toBe(1);
    const tela = await obter(dono, URL_DONO);
    expect(tela.body).toContain(TEXTO_DE_COMECAR);
  });

  it("EW18 no limite do simulador: 429 na própria página, com o texto do limite; a entrevista não muda", async () => {
    const d = await abrirAmbienteDonoWeb({ env: { SECRETARIA_SIMULADOR_POR_DIA: "1" } });
    try {
      await limparAmbienteDonoWeb(d);
      const { empresa } = await empresaVazia(EMAIL_DONO_LIMITE);
      const dono = await entrarComo(d, EMAIL_DONO_LIMITE);
      const primeira = await postarLogado(dono, URL_COMECAR, { ramo: "barbearia" });
      expect(primeira.statusCode).toBe(303);
      // O mesmo ramo: a entrevista não muda antes do limite (a troca de ramo vem antes do laço, por ordem).
      const segunda = await postarLogado(dono, URL_COMECAR, { ramo: "barbearia" });
      expect(segunda.statusCode).toBe(429);
      expect(segunda.body).toContain(
        "Você chegou ao limite de mensagens de teste de hoje (1). O limite protege o custo da Axiordos e volta amanhã.",
      );
      expect((await linhasDaEntrevista(empresa))[0]?.ramo).toBe("barbearia");
    } finally {
      await fecharAmbienteDonoWeb(d);
    }
  });

  it("EW19 sem _csrf: 403 e nada gravado; funcionário: 403; sem sessão: 303 para /entrar", async () => {
    const { empresa } = await empresaVazia();
    const dono = await entrarComo(w, EMAIL_VAZIA);
    const semCsrf = await postarForm(dono, URL_COMECAR, { ramo: "barbearia" });
    expect(semCsrf.statusCode).toBe(403);
    expect(await linhasDaEntrevista(empresa)).toHaveLength(0);

    await criarFuncionarioA(w, mundo.empA);
    const funcionario = await entrarComo(w, EMAIL_FUNCIONARIO_A);
    expect((await postarLogado(funcionario, URL_COMECAR, { ramo: "salao" })).statusCode).toBe(403);
    expect((await obter(funcionario, URL_COMECAR)).statusCode).toBe(403);

    const anonimo = novoNavegador(w.servidor);
    const semSessao = await obter(anonimo, URL_COMECAR);
    expect(semSessao.statusCode).toBe(303);
    expect(semSessao.headers.location).toBe("/entrar");
    // Sem sessão, o POST não passa da guarda nem do CSRF: nada é gravado (o código é o da guarda).
    const postSemSessao = await postarForm(anonimo, URL_COMECAR, { ramo: "salao" });
    expect([303, 403]).toContain(postSemSessao.statusCode);
    expect(await linhasDaEntrevista(empresa)).toHaveLength(0);
  });

  it("EW20 duas empresas: a entrevista de A não aparece em B, que segue sem entrevista", async () => {
    const donoA = await entrarComo(w, EMAIL_DONO_A);
    const aberto = await postarLogado(donoA, URL_COMECAR, { ramo: "salao" });
    expect(aberto.statusCode).toBe(303);
    expect((await linhasDaEntrevista(mundo.empA))[0]?.ramo).toBe("salao");

    const donoB = await entrarComo(w, EMAIL_DONO_B);
    const paginaB = await obter(donoB, URL_COMECAR);
    expect(paginaB.body).not.toMatch(/value="salao"[^>]*checked/);
    expect(paginaB.body).toContain(ROTULO_CONVERSAR);
    expect(await linhasDaEntrevista(mundo.empB)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------
// A tela do dono e o início
// ---------------------------------------------------------------------------------------------

describe("EW a tela do dono sem nome de atendente", () => {
  it("EW21 com entrevista em andamento, a tela abre (sem nome); com teto, também abre; sem entrevista, manda configurar", async () => {
    const dono = await entrarComo(w, EMAIL_DONO_A);
    expect((await obter(dono, URL_DONO)).statusCode).toBe(303);

    await postarLogado(dono, URL_COMECAR, { ramo: "salao" });
    const aberta = await obter(dono, URL_DONO);
    expect(aberta.statusCode).toBe(200);
    expect(aberta.body).toContain(perguntaDoBloco("nome", "salao"));

    const ent = criarEntrevistaConfig({ comEmpresa: w.db.comEmpresa });
    await ent.marcarTeto(mundo.empA, mundo.contaDonoA);
    const comTeto = await obter(dono, URL_DONO);
    expect(comTeto.statusCode).toBe(200);

    const semEntrevista = await empresaVazia("semnome@a.test");
    expect(semEntrevista.empresa).toBeTruthy();
    const outro = await entrarComo(w, "semnome@a.test");
    const r = await obter(outro, URL_DONO);
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/painel/secretaria?aviso=configurar");
  });

  it("EW22 o texto do rodapé da tela do dono traz o link Começar", async () => {
    const dono = await entrarComo(w, EMAIL_DONO_A);
    await postarLogado(dono, URL_COMECAR, { ramo: "salao" });
    const r = await obter(dono, URL_DONO);
    expect(r.body).toContain(`<a href="${URL_COMECAR}">Começar</a>`);
  });
});

describe("EW o início do painel e o link Começar", () => {
  it("EW23 sem o mínimo completo: o aviso da ligação tem o link Começar", async () => {
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(dono, "/painel");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain(`<a href="${URL_COMECAR}">Começar</a>`);
    // Os dois links separados por espaço: o HTML não sai colado ("Ver a secretáriaComeçar").
    expect(r.body).toContain(`Ver a secretária</a> <a href="${URL_COMECAR}">Começar</a>`);
  });

  it("EW24 com tudo pronto e a secretária desligada: o aviso aparece, sem o link Começar", async () => {
    await w.s.config.salvarConfigSecretaria(mundo.empA, w.db.ator, {
      nomeAtendente: "Ana",
      tom: "informal",
      informarPrecos: true,
      informacoesNegocio: null,
    });
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(dono, "/painel");
    expect(r.body).toContain("A secretária está desligada:");
    expect(r.body).not.toContain(`href="${URL_COMECAR}"`);
  });
});

describe("EW recusas do laço e corrida entre duas abas", () => {
  it("EW25 o laço recusa a conversa: empresa inativa vira 503 e mensagem repetida vira 409, com o aviso na própria página", async () => {
    await empresaVazia();
    const recusas = [
      {
        motivo: "desligada",
        status: 503,
        texto: "O Modo Dono não pode atender esta empresa agora.",
      },
      { motivo: "duplicada", status: 409, texto: "Esta mensagem já foi recebida." },
    ] as const;
    for (const recusa of recusas) {
      const s2 = await criarServidorDeTeste({
        plataforma: w.web.plat,
        modoDono: {
          receber: async () => ({ situacao: "recusada", motivo: recusa.motivo }),
        } as unknown as LacoDono,
        configSecretaria: lerConfigSecretaria({}),
      });
      try {
        const dono = novoNavegador(s2);
        await entrarComSucesso(dono, EMAIL_VAZIA);
        const r = await postarLogado(dono, URL_COMECAR, { ramo: "oficina" });
        expect(r.statusCode).toBe(recusa.status);
        expect(r.body).toContain(recusa.texto);
      } finally {
        await s2.fechar();
      }
    }
  });

  it("EW26 corrida: a entrevista que outra aba criou (salão) vence, e o ramo passa a ser o do pedido (oficina)", async () => {
    const { empresa, conta } = await empresaVazia();
    await criarEntrevistaConfig({ comEmpresa: w.db.comEmpresa }).iniciar(empresa, conta, "salao");
    const dono = await entrarComo(w, EMAIL_VAZIA);
    corrida.proximaLeituraVazia = true;
    const r = await postarLogado(dono, URL_COMECAR, { ramo: "oficina" });
    expect(corrida.proximaLeituraVazia).toBe(false);
    expect(r.statusCode).toBe(303);
    const linhas = await linhasDaEntrevista(empresa);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.ramo).toBe("oficina");
  });
});
