import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  TEXTO_AVISO_DESLIGADA,
  TEXTO_AVISO_PARADA,
  TEXTO_CONFIRMACAO_DESLIGAR,
  TEXTO_DESLIGADA_LIGACAO,
  TEXTO_INCOMPLETA,
  TEXTO_INCOMPLETA_NA_URL,
  TEXTO_LIGADA,
  TEXTO_OK_DESLIGADA,
  TEXTO_OK_LIGADA,
  TEXTO_PARADA,
  TEXTO_SIMULADOR_DESLIGADA,
  TEXTO_SIMULADOR_PARADA,
} from "../src/dominio/ligar-secretaria.ts";
import { ASSUNTO_SECRETARIA_LIGADA } from "../src/email/modelos.ts";
import { aguardarEnvios, postarLogado } from "./ajudantes/acesso.ts";
import { comoDonoAtor } from "./ajudantes/agenda.ts";
import { comoDono } from "./ajudantes/banco.ts";
import { avisosLigadaDe, ligacaoDe } from "./ajudantes/ligar.ts";
import { contar, inserirConversaDireta, telefoneReal } from "./ajudantes/secretaria.ts";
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
import { obter, postarForm } from "./ajudantes/web.ts";

/**
 * Ligar e desligar pelo painel (R20): rotas, papéis, CSRF, o cartão da configuração, a confirmação
 * de desligar, o aviso no início, a faixa do simulador e o e-mail da primeira ligação.
 */

let w: AmbienteSecretariaWeb;
let mundo: MundoWeb;
let empA: EmpresaId;
let empB: EmpresaId;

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
  empB = mundo.empB;
});

const VALIDO = {
  nome_atendente: "Ana",
  tom: "formal",
  informar_precos: "sim",
  informacoes_negocio: "Aceitamos Pix.",
};

const situacaoDe = async (empresa: EmpresaId) => ligacaoDe(w.db).lerSituacao(empresa);
/** Configuração, avisos da ligação e auditoria da empresa, para ver se uma leitura gravou algo. */
const fotoDaLigacao = (empresa: EmpresaId) =>
  comoDono(w.db.dono, empresa, async (c) => {
    const config = await c.query("SELECT * FROM public.secretaria_config");
    const avisos = await c.query("SELECT * FROM public.avisos_email");
    const auditoria = await c.query("SELECT count(*)::int AS n FROM public.auditoria");
    return JSON.stringify([config.rows, avisos.rows, auditoria.rows]);
  });

const auditoriaDeSecretaria = (empresa: EmpresaId) =>
  comoDono(w.db.dono, empresa, async (c) => {
    const r = await c.query<{ ator_id: string | null }>(
      "SELECT ator_id FROM public.auditoria WHERE tabela = 'secretaria_config' ORDER BY id",
    );
    return r.rows;
  });

/** Põe o nome da atendente pelo painel (o mínimo pede), como o dono faria. */
async function darNomePeloPainel(email = EMAIL_DONO_A) {
  const s = await entrarComo(w, email);
  const r = await postarLogado(s, "/painel/secretaria", VALIDO);
  expect(r.statusCode).toBe(303);
  return s;
}

describe("acesso por papel e CSRF", () => {
  it("funcionário recebe 403 nas quatro rotas e nada é gravado", async () => {
    await criarFuncionarioA(w, empA);
    const s = await entrarComo(w, EMAIL_FUNCIONARIO_A);
    expect((await obter(s, "/painel/secretaria")).statusCode).toBe(403);
    expect((await postarLogado(s, "/painel/secretaria/ligar", {})).statusCode).toBe(403);
    expect((await obter(s, "/painel/secretaria/desligar")).statusCode).toBe(403);
    expect((await postarLogado(s, "/painel/secretaria/desligar", {})).statusCode).toBe(403);
    expect((await situacaoDe(empA)).ligada).toBe(false);
    expect(await contar(w.db, empA, "auditoria", "tabela = 'secretaria_config'")).toBe(0);
  });

  it("POST de ligar sem _csrf dá 403 e nada é gravado", async () => {
    await darNomePeloPainel();
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await postarForm(s, "/painel/secretaria/ligar", {});
    expect(r.statusCode).toBe(403);
    expect((await situacaoDe(empA)).ligada).toBe(false);
  });

  it("POST de desligar sem _csrf dá 403 e a secretária segue ligada", async () => {
    const s = await darNomePeloPainel();
    expect((await postarLogado(s, "/painel/secretaria/ligar", {})).statusCode).toBe(303);
    const sem = await entrarComo(w, EMAIL_DONO_A);
    expect((await postarForm(sem, "/painel/secretaria/desligar", {})).statusCode).toBe(403);
    expect((await situacaoDe(empA)).ligada).toBe(true);
  });

  it("dono da empresa B não liga nem desliga a A", async () => {
    const sA = await darNomePeloPainel();
    expect((await postarLogado(sA, "/painel/secretaria/ligar", {})).statusCode).toBe(303);
    expect((await situacaoDe(empA)).ligada).toBe(true);
    const sB = await entrarComo(w, EMAIL_DONO_B);
    await postarLogado(sB, "/painel/secretaria/desligar", {});
    expect((await situacaoDe(empA)).ligada).toBe(true);
    expect((await situacaoDe(empB)).ligada).toBe(false);
  });
});

describe("páginas e o cartão da configuração", () => {
  it("os GET das duas páginas não mudam configuração, avisos nem auditoria", async () => {
    const s = await darNomePeloPainel();
    await postarLogado(s, "/painel/secretaria/ligar", {});
    // O e-mail da primeira ligação sai depois da resposta: espera antes de tirar a foto.
    await aguardarEnvios(w.servidor);
    const antes = await fotoDaLigacao(empA);
    expect((await obter(s, "/painel/secretaria")).statusCode).toBe(200);
    expect((await obter(s, "/painel/secretaria/desligar")).statusCode).toBe(200);
    expect(await fotoDaLigacao(empA)).toEqual(antes);
  });

  it("incompleta: explica o que falta, não mostra o botão e a volta com aviso repete a explicação", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    const g = await obter(s, "/painel/secretaria");
    expect(g.body).toContain("falta");
    expect(g.body).not.toContain("Ligar a secretária");
    const p = await postarLogado(s, "/painel/secretaria/ligar", {});
    expect(p.statusCode).toBe(303);
    expect(p.headers.location).toBe("/painel/secretaria?aviso=incompleta");
    const volta = await obter(s, "/painel/secretaria?aviso=incompleta");
    expect(volta.body).toContain(TEXTO_INCOMPLETA_NA_URL);
    expect((await situacaoDe(empA)).ligada).toBe(false);
  });

  it("completa e desligada: mostra o botão de ligar", async () => {
    const s = await darNomePeloPainel();
    const g = await obter(s, "/painel/secretaria");
    expect(g.body).toContain("Ligar a secretária");
  });

  it("administrador atuando liga, e a auditoria leva a conta dele", async () => {
    const { s, contaId } = await entrarComoAdminAtuando(w, empA);
    await postarLogado(s, "/painel/secretaria", VALIDO);
    const r = await postarLogado(s, "/painel/secretaria/ligar", {});
    expect(r.statusCode).toBe(303);
    expect((await situacaoDe(empA)).ligada).toBe(true);
    const linhas = await auditoriaDeSecretaria(empA);
    expect(linhas.at(-1)?.ator_id).toBe(contaId);
  });
});

describe("desligar com confirmação", () => {
  async function ligadaComConversas(n: number) {
    const s = await darNomePeloPainel();
    await postarLogado(s, "/painel/secretaria/ligar", {});
    for (let i = 0; i < n; i += 1) {
      await inserirConversaDireta(w.db, empA, {
        telefone: telefoneReal(100 + i),
        canal: "whatsapp",
      });
    }
    return s;
  }

  it("com 0 conversas abertas diz que nenhuma está aberta", async () => {
    const s = await ligadaComConversas(0);
    const r = await obter(s, "/painel/secretaria/desligar");
    expect(r.body).toContain("Nenhuma conversa de cliente está aberta agora.");
  });

  it("com 1 conversa aberta diz no singular", async () => {
    const s = await ligadaComConversas(1);
    const r = await obter(s, "/painel/secretaria/desligar");
    expect(r.body).toContain("1 conversa");
    expect(r.body).not.toContain("1 conversas");
  });

  it("com 2 conversas abertas diz no plural", async () => {
    const s = await ligadaComConversas(2);
    const r = await obter(s, "/painel/secretaria/desligar");
    expect(r.body).toContain("2 conversas");
  });

  it("desligar pela confirmação desliga e a volta mostra a mensagem de desligada", async () => {
    const s = await ligadaComConversas(0);
    const r = await postarLogado(s, "/painel/secretaria/desligar", {});
    expect(r.headers.location).toBe("/painel/secretaria?ok=desligada");
    expect((await situacaoDe(empA)).ligada).toBe(false);
  });

  it("com a secretária já desligada, a página de desligar manda de volta à configuração", async () => {
    const s = await darNomePeloPainel();
    const r = await obter(s, "/painel/secretaria/desligar");
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/painel/secretaria");
  });
});

describe("aviso no início do painel", () => {
  it("desligada: o dono vê o aviso de desligada", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    expect((await obter(s, "/painel")).body).toContain(TEXTO_AVISO_DESLIGADA);
  });

  it("ligada mas parada: o aviso diz o que falta", async () => {
    const s = await darNomePeloPainel();
    await postarLogado(s, "/painel/secretaria/ligar", {});
    await comoDonoAtor(w.db.dono, empA, w.db.ator, (c) =>
      c.query("UPDATE public.servicos SET ativo = false WHERE empresa_id = $1", [empA]),
    );
    const r = await obter(s, "/painel");
    expect(r.body).toContain(TEXTO_AVISO_PARADA);
    expect(r.body).toContain("serviço");
  });

  it("ligada e completa: nenhum aviso de ligação", async () => {
    const s = await darNomePeloPainel();
    await postarLogado(s, "/painel/secretaria/ligar", {});
    const r = await obter(s, "/painel");
    expect(r.body).not.toContain(TEXTO_AVISO_DESLIGADA);
    expect(r.body).not.toContain(TEXTO_AVISO_PARADA);
  });

  it("administrador atuando vê o aviso de desligada", async () => {
    const { s } = await entrarComoAdminAtuando(w, empA);
    expect((await obter(s, "/painel")).body).toContain(TEXTO_AVISO_DESLIGADA);
  });

  it("funcionário não vê aviso de ligação em nenhuma situação", async () => {
    await criarFuncionarioA(w, empA);
    const s = await entrarComo(w, EMAIL_FUNCIONARIO_A);
    const r = await obter(s, "/painel");
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain(TEXTO_AVISO_DESLIGADA);
    expect(r.body).not.toContain(TEXTO_AVISO_PARADA);
  });
});

describe("faixa do simulador", () => {
  it("desligada: a faixa de desligada aparece na página de testar", async () => {
    const s = await darNomePeloPainel();
    const r = await obter(s, "/painel/secretaria/testar");
    expect(r.body).toContain(TEXTO_SIMULADOR_DESLIGADA);
    expect(r.body).not.toContain(TEXTO_SIMULADOR_PARADA);
  });

  it("parada: a faixa de parada aparece na página de testar", async () => {
    const s = await darNomePeloPainel();
    await postarLogado(s, "/painel/secretaria/ligar", {});
    await comoDonoAtor(w.db.dono, empA, w.db.ator, (c) =>
      c.query("UPDATE public.servicos SET ativo = false WHERE empresa_id = $1", [empA]),
    );
    const r = await obter(s, "/painel/secretaria/testar");
    expect(r.body).toContain(TEXTO_SIMULADOR_PARADA);
    expect(r.body).not.toContain(TEXTO_SIMULADOR_DESLIGADA);
  });

  it("ligada e completa: nenhuma faixa", async () => {
    const s = await darNomePeloPainel();
    await postarLogado(s, "/painel/secretaria/ligar", {});
    const r = await obter(s, "/painel/secretaria/testar");
    expect(r.body).not.toContain(TEXTO_SIMULADOR_DESLIGADA);
    expect(r.body).not.toContain(TEXTO_SIMULADOR_PARADA);
  });
});

describe("e-mail da primeira ligação", () => {
  it("sai depois da resposta: o aviso fica enviado e o e-mail traz o assunto da ligação", async () => {
    const s = await darNomePeloPainel();
    const r = await postarLogado(s, "/painel/secretaria/ligar", {});
    expect(r.headers.location).toBe("/painel/secretaria?ok=ligada");
    await aguardarEnvios(w.servidor);
    const avisos = await avisosLigadaDe(w.db, empA);
    expect(avisos).toHaveLength(1);
    expect(avisos[0]?.estado).toBe("enviado");
    expect(w.servidor.enviador.enviados.map((m) => m.assunto)).toContain(ASSUNTO_SECRETARIA_LIGADA);
  });

  it("aviso que falhou aparece no cartão da configuração", async () => {
    const s = await darNomePeloPainel();
    await postarLogado(s, "/painel/secretaria/ligar", {});
    await comoDonoAtor(w.db.dono, empA, w.db.ator, (c) =>
      c.query(
        "UPDATE public.avisos_email SET estado = 'falhou', erro = 'smtp' WHERE tipo = 'ligada'",
      ),
    );
    const r = await obter(s, "/painel/secretaria");
    expect(r.body).toContain("Não conseguimos confirmar o envio do e-mail de aviso");
    const h = await obter(s, "/painel/secretaria/historico");
    expect(h.statusCode).toBe(200);
    expect(h.body).toContain(
      "Primeira ligação: Não conseguimos confirmar o envio do e-mail de aviso",
    );
  });

  it("religar não grava aviso novo", async () => {
    const s = await darNomePeloPainel();
    await postarLogado(s, "/painel/secretaria/ligar", {});
    await postarLogado(s, "/painel/secretaria/desligar", {});
    await postarLogado(s, "/painel/secretaria/ligar", {});
    expect(await avisosLigadaDe(w.db, empA)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// Conteúdo exato das telas (R20): cartão nas situações, item a item, links, mensagens e faixas
// ---------------------------------------------------------------------------------------------

/** Os itens do cartão como aparecem no HTML: o link do item e "pronto" ou "falta". */
const itemNoCartao = (rotulo: string, href: string, situacao: "pronto" | "falta") =>
  `<li><a href="${href}">${rotulo}</a>: ${situacao}</li>`;

describe("cartão da configuração: o conteúdo de cada situação", () => {
  it("desligada e incompleta: título, explicação, itens com link e sem botão de ligar", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, "/painel/secretaria");
    expect(r.body).toContain('<h2 class="ax-titulo-secao">Desligada</h2>');
    expect(r.body).toContain(TEXTO_DESLIGADA_LIGACAO.explica);
    expect(r.body).toContain(
      itemNoCartao("Nome da atendente", "/painel/secretaria#configuracao", "falta"),
    );
    expect(r.body).toContain(itemNoCartao("Um serviço ativo", "/painel/servicos", "pronto"));
    expect(r.body).toContain(
      itemNoCartao("Um horário de funcionamento", "/painel/horarios", "pronto"),
    );
    expect(r.body).toContain(
      itemNoCartao("Um profissional que faça um serviço ativo", "/painel/profissionais", "pronto"),
    );
    expect(r.body).toContain(TEXTO_INCOMPLETA);
    expect(r.body).not.toContain('action="/painel/secretaria/ligar"');
    expect(r.body).not.toContain("/painel/secretaria/desligar");
  });

  it("desligada e completa: o formulário de ligar, e nenhum link de desligar", async () => {
    const s = await darNomePeloPainel();
    const r = await obter(s, "/painel/secretaria");
    expect(r.body).toContain('<h2 class="ax-titulo-secao">Desligada</h2>');
    expect(r.body).toContain('action="/painel/secretaria/ligar"');
    expect(r.body).toContain("Ligar a secretária");
    expect(r.body).not.toContain(TEXTO_INCOMPLETA);
    expect(r.body).not.toContain('href="/painel/secretaria/desligar"');
  });

  it("ligada e completa: título, explicação, link de desligar e nenhum botão de ligar", async () => {
    const s = await darNomePeloPainel();
    await postarLogado(s, "/painel/secretaria/ligar", {});
    const r = await obter(s, "/painel/secretaria");
    expect(r.body).toContain(`<h2 class="ax-titulo-secao">${TEXTO_LIGADA.titulo}</h2>`);
    expect(r.body).toContain(TEXTO_LIGADA.explica);
    expect(r.body).toContain('<a href="/painel/secretaria/desligar">Desligar</a>');
    expect(r.body).not.toContain('action="/painel/secretaria/ligar"');
    expect(r.body).not.toContain(TEXTO_PARADA.titulo);
  });

  it("ligada mas parada: o título diz o que falta, a explicação é a de parada e o link de desligar continua", async () => {
    const s = await darNomePeloPainel();
    await postarLogado(s, "/painel/secretaria/ligar", {});
    await comoDonoAtor(w.db.dono, empA, w.db.ator, (c) =>
      c.query("UPDATE public.servicos SET ativo = false WHERE empresa_id = $1", [empA]),
    );
    const r = await obter(s, "/painel/secretaria");
    expect(r.body).toContain(
      `<h2 class="ax-titulo-secao">${TEXTO_PARADA.titulo}: falta um serviço ativo e um profissional que faça um serviço ativo</h2>`,
    );
    expect(r.body).toContain(TEXTO_PARADA.explica);
    expect(r.body).not.toContain(`>${TEXTO_LIGADA.titulo}</h2>`);
    expect(r.body).toContain('<a href="/painel/secretaria/desligar">Desligar</a>');
  });

  it("o id configuracao está no formulário de configuração", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    expect((await obter(s, "/painel/secretaria")).body).toContain('id="configuracao"');
  });

  // Um item de cada vez: os outros três ficam prontos. O cartão diz "falta" só no que falta.
  it.each([
    {
      caso: "sem nome da atendente",
      faz: async () => undefined,
      nome: "falta",
      servico: "pronto",
      horario: "pronto",
      profissional: "pronto",
      nomeDaPreparacao: false,
    },
    {
      caso: "sem horário de funcionamento",
      faz: () =>
        comoDonoAtor(w.db.dono, empA, w.db.ator, (c) =>
          c.query("DELETE FROM public.horarios_funcionamento WHERE empresa_id = $1", [empA]),
        ),
      nome: "pronto",
      servico: "pronto",
      horario: "falta",
      profissional: "pronto",
      nomeDaPreparacao: true,
    },
    {
      caso: "sem profissional ativo",
      faz: () =>
        comoDonoAtor(w.db.dono, empA, w.db.ator, (c) =>
          c.query("UPDATE public.profissionais SET ativo = false WHERE empresa_id = $1", [empA]),
        ),
      nome: "pronto",
      servico: "pronto",
      horario: "pronto",
      profissional: "falta",
      nomeDaPreparacao: true,
    },
    {
      caso: "sem serviço ativo (e, por isso, sem profissional)",
      faz: () =>
        comoDonoAtor(w.db.dono, empA, w.db.ator, (c) =>
          c.query("UPDATE public.servicos SET ativo = false WHERE empresa_id = $1", [empA]),
        ),
      nome: "pronto",
      servico: "falta",
      horario: "pronto",
      profissional: "falta",
      nomeDaPreparacao: true,
    },
  ])("cada item sai como pronto ou falta: $caso", async (caso) => {
    const s = caso.nomeDaPreparacao ? await darNomePeloPainel() : await entrarComo(w, EMAIL_DONO_A);
    await caso.faz();
    const r = await obter(s, "/painel/secretaria");
    expect(r.body).toContain(
      itemNoCartao(
        "Nome da atendente",
        "/painel/secretaria#configuracao",
        caso.nome as "pronto" | "falta",
      ),
    );
    expect(r.body).toContain(
      itemNoCartao("Um serviço ativo", "/painel/servicos", caso.servico as "pronto" | "falta"),
    );
    expect(r.body).toContain(
      itemNoCartao(
        "Um horário de funcionamento",
        "/painel/horarios",
        caso.horario as "pronto" | "falta",
      ),
    );
    expect(r.body).toContain(
      itemNoCartao(
        "Um profissional que faça um serviço ativo",
        "/painel/profissionais",
        caso.profissional as "pronto" | "falta",
      ),
    );
  });

  it("resposta 400 do formulário também mostra o cartão", async () => {
    const s = await darNomePeloPainel();
    const r = await postarLogado(s, "/painel/secretaria", { ...VALIDO, nome_atendente: "" });
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain('<h2 class="ax-titulo-secao">Desligada</h2>');
    expect(r.body).toContain('action="/painel/secretaria/ligar"');
  });

  it("?ok=ligada só mostra a mensagem de ligada quando a secretária atende", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    expect((await obter(s, "/painel/secretaria?ok=ligada")).body).not.toContain(TEXTO_OK_LIGADA);
    const pronta = await darNomePeloPainel();
    await postarLogado(pronta, "/painel/secretaria/ligar", {});
    expect((await obter(pronta, "/painel/secretaria?ok=ligada")).body).toContain(TEXTO_OK_LIGADA);
  });

  it("as mensagens de sucesso são as certas: ligada e desligada", async () => {
    const s = await darNomePeloPainel();
    expect((await obter(s, "/painel/secretaria?ok=desligada")).body).toContain(TEXTO_OK_DESLIGADA);
    expect((await obter(s, "/painel/secretaria?ok=desligada")).body).not.toContain(TEXTO_OK_LIGADA);
    await postarLogado(s, "/painel/secretaria/ligar", {});
    expect((await obter(s, "/painel/secretaria?ok=ligada")).body).toContain(TEXTO_OK_LIGADA);
    expect((await obter(s, "/painel/secretaria?ok=ligada")).body).not.toContain(TEXTO_OK_DESLIGADA);
  });

  it("?ok=ligada com a secretária ligada mas parada (serviço desativado) não mostra 'Secretária ligada.'", async () => {
    const s = await darNomePeloPainel();
    await postarLogado(s, "/painel/secretaria/ligar", {});
    expect((await situacaoDe(empA)).atende).toBe(true);
    await comoDonoAtor(w.db.dono, empA, w.db.ator, (c) =>
      c.query("UPDATE public.servicos SET ativo = false WHERE empresa_id = $1", [empA]),
    );
    const parada = await situacaoDe(empA);
    expect(parada.ligada).toBe(true);
    expect(parada.atende).toBe(false);
    const r = await obter(s, "/painel/secretaria?ok=ligada");
    expect(r.body).not.toContain(TEXTO_OK_LIGADA);
  });

  it("?ok=desligada com a secretária ligada não mostra 'Secretária desligada.'", async () => {
    const s = await darNomePeloPainel();
    await postarLogado(s, "/painel/secretaria/ligar", {});
    expect((await situacaoDe(empA)).ligada).toBe(true);
    const r = await obter(s, "/painel/secretaria?ok=desligada");
    expect(r.body).not.toContain(TEXTO_OK_DESLIGADA);
  });

  it("a volta de ligar com a secretária ainda incompleta mostra o aviso de incompleta", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, "/painel/secretaria?aviso=incompleta");
    expect(r.body).toContain(TEXTO_INCOMPLETA_NA_URL);
    expect(r.body).not.toContain(TEXTO_OK_LIGADA);
  });
});

describe("confirmação de desligar: os dois avisos e o link de volta", () => {
  it("mostra os dois avisos, o botão e o link Voltar", async () => {
    const s = await darNomePeloPainel();
    await postarLogado(s, "/painel/secretaria/ligar", {});
    const r = await obter(s, "/painel/secretaria/desligar");
    for (const aviso of TEXTO_CONFIRMACAO_DESLIGAR) {
      expect(r.body).toContain(aviso);
    }
    expect(r.body).toContain("Desligar a secretária");
    expect(r.body).toContain('<a href="/painel/secretaria">Voltar</a>');
  });
});

describe("falha na leitura: a página segue sem o aviso (informação de apoio)", () => {
  /** Tira o direito de ler a situação (só para este teste): a leitura falha no banco. */
  async function falharALeituraDaSituacao(): Promise<() => Promise<void>> {
    await comoDonoAtor(w.db.dono, empA, w.db.ator, (c) =>
      c.query("REVOKE EXECUTE ON FUNCTION app.minimo_da_secretaria() FROM zapat_app"),
    );
    return async () => {
      await comoDonoAtor(w.db.dono, empA, w.db.ator, (c) =>
        c.query("GRANT EXECUTE ON FUNCTION app.minimo_da_secretaria() TO zapat_app"),
      );
    };
  }

  it("o início abre (200) e não mostra o aviso da ligação", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    const voltar = await falharALeituraDaSituacao();
    try {
      const r = await obter(s, "/painel");
      expect(r.statusCode).toBe(200);
      expect(r.body).not.toContain(TEXTO_AVISO_DESLIGADA);
      expect(r.body).not.toContain(TEXTO_AVISO_PARADA);
    } finally {
      await voltar();
    }
  });

  it("o simulador abre (200) e não mostra a faixa", async () => {
    const s = await darNomePeloPainel();
    const voltar = await falharALeituraDaSituacao();
    try {
      const r = await obter(s, "/painel/secretaria/testar");
      expect(r.statusCode).toBe(200);
      expect(r.body).not.toContain(TEXTO_SIMULADOR_DESLIGADA);
      expect(r.body).not.toContain(TEXTO_SIMULADOR_PARADA);
    } finally {
      await voltar();
    }
  });
});
