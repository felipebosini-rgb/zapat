import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { MENSAGEM_CHAMAR_DONO } from "../src/web/secretaria-comum.ts";
import { contaComSenha, novoNavegador, postarLogado } from "./ajudantes/acesso.ts";
import { comoDono } from "./ajudantes/banco.ts";
import { erroDoModelo } from "./ajudantes/modelo-falso.ts";
import { telefoneTeste } from "./ajudantes/secretaria.ts";
import {
  type AmbienteSecretariaWeb,
  abrirAmbienteSecretariaWeb,
  criarFuncionarioA,
  EMAIL_ADMIN,
  EMAIL_DONO_A,
  EMAIL_DONO_B,
  entrarComo,
  entrarComoAdminAtuando,
  fecharAmbienteSecretariaWeb,
  limparAmbienteSecretariaWeb,
  type MundoWeb,
  montarMundoWeb,
} from "./ajudantes/secretaria-web.ts";
import { obter, postarForm } from "./ajudantes/web.ts";

/**
 * T1. Configuração da secretária no painel (`/painel/secretaria`): papéis, CSRF, validação,
 * auditoria, texto fixo da R7 e a mensagem fixa de "chamar o dono".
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
  informacoes_negocio: "Aceitamos Pix.\nEndereço: Rua das Flores, 10.",
};

async function configNoBanco(empresa: EmpresaId) {
  return comoDono(w.db.dono, empresa, async (c) => {
    const r = await c.query<{
      nome_atendente: string | null;
      tom: string;
      informar_precos: boolean;
      informacoes_negocio: string | null;
      versao: number;
    }>(
      "SELECT nome_atendente, tom, informar_precos, informacoes_negocio, versao FROM public.secretaria_config",
    );
    return r.rows;
  });
}

async function auditoriaDaConfig(empresa: EmpresaId) {
  return comoDono(w.db.dono, empresa, async (c) => {
    const r = await c.query<{ acao: string; ator_id: string | null }>(
      "SELECT acao, ator_id FROM public.auditoria WHERE tabela = 'secretaria_config' ORDER BY id",
    );
    return r.rows;
  });
}

describe("T1 acesso por papel", () => {
  it("o dono abre a configuração, com o texto fixo da R7 e o aviso de que vale para as próximas conversas", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, "/painel/secretaria");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain(
      "A regra de nunca negar que é uma assistente virtual quando perguntada a sério é fixa e não pode ser desligada.",
    );
    expect(r.body).toContain("Mudanças valem para as próximas conversas.");
    // Sem JavaScript: nenhuma tag de script.
    expect(r.body).not.toContain("<script");
  });

  it("mostra as duas frases de exemplo de tom e o contador de 4.000 letras", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, "/painel/secretaria");
    expect(r.body).toContain("Informal. Exemplo:");
    expect(r.body).toContain("Formal. Exemplo:");
    expect(r.body).toContain('maxlength="4000"');
    expect(r.body).toContain("4.000");
  });

  it("o administrador atuando também abre e salva, e a auditoria leva a conta dele", async () => {
    const { s, contaId } = await entrarComoAdminAtuando(w, empA);
    expect((await obter(s, "/painel/secretaria")).statusCode).toBe(200);
    const r = await postarLogado(s, "/painel/secretaria", VALIDO);
    expect(r.statusCode).toBe(303);
    expect((await auditoriaDaConfig(empA)).map((l) => l.ator_id)).toEqual([contaId]);
  });

  it("o administrador sem empresa em atuação vai para /admin", async () => {
    await contaComSenha(w.db.dono, { email: EMAIL_ADMIN, papel: "admin_axiordos", nome: "Admin" });
    const s = await entrarComo(w, EMAIL_ADMIN);
    const g = await obter(s, "/painel/secretaria");
    expect(g.statusCode).toBe(303);
    expect(g.headers.location).toBe("/admin");
    const p = await postarLogado(s, "/painel/secretaria", VALIDO);
    expect(p.statusCode).toBe(303);
    expect(p.headers.location).toBe("/admin");
  });

  it("o funcionário recebe 403 no GET e no POST, e nada é gravado", async () => {
    await criarFuncionarioA(w, empA);
    const s = await entrarComo(w, "func@a.test");
    const g = await obter(s, "/painel/secretaria");
    expect(g.statusCode).toBe(403);
    expect(g.body).toContain("Acesso negado");
    const p = await postarLogado(s, "/painel/secretaria", VALIDO);
    expect(p.statusCode).toBe(403);
    expect(await configNoBanco(empA)).toEqual([]);
  });

  it("sem sessão vai para /entrar", async () => {
    const r = await obter(novoNavegador(w.servidor), "/painel/secretaria");
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/entrar");
  });
});

describe("T1 CSRF e origem", () => {
  it("POST sem _csrf dá 403 e nada é gravado", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await postarForm(s, "/painel/secretaria", VALIDO);
    expect(r.statusCode).toBe(403);
    expect(await configNoBanco(empA)).toEqual([]);
  });

  it("POST com _csrf de outra sessão dá 403", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await postarForm(s, "/painel/secretaria", { ...VALIDO, _csrf: "x".repeat(43) });
    expect(r.statusCode).toBe(403);
    expect(await configNoBanco(empA)).toEqual([]);
  });

  it("POST de outra origem dá 403 mesmo com o token certo", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await postarLogado(s, "/painel/secretaria", VALIDO, {
      origin: "https://site-malicioso.test",
      secFetchSite: "cross-site",
    });
    expect(r.statusCode).toBe(403);
    expect(await configNoBanco(empA)).toEqual([]);
  });
});

describe("T1 salvar, validar e auditar", () => {
  it("salva, volta por 303 e a tela mostra o que foi guardado", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await postarLogado(s, "/painel/secretaria", VALIDO);
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/painel/secretaria?ok=salvo");
    const linhas = await configNoBanco(empA);
    expect(linhas).toEqual([
      {
        nome_atendente: "Ana",
        tom: "formal",
        informar_precos: true,
        informacoes_negocio: "Aceitamos Pix.\nEndereço: Rua das Flores, 10.",
        versao: 1,
      },
    ]);
    const g = await obter(s, "/painel/secretaria?ok=salvo");
    expect(g.body).toContain("A configuração da secretária foi salva.");
    expect(g.body).toContain('value="Ana"');
    expect(g.body).toContain("Aceitamos Pix.");
  });

  it("a auditoria guarda a conta do dono que configurou", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    await postarLogado(s, "/painel/secretaria", VALIDO);
    const auditoria = await auditoriaDaConfig(empA);
    expect(auditoria).toEqual([{ acao: "inserir", ator_id: mundo.contaDonoA }]);
    await postarLogado(s, "/painel/secretaria", { ...VALIDO, nome_atendente: "Bia" });
    expect((await auditoriaDaConfig(empA)).map((l) => [l.acao, l.ator_id])).toEqual([
      ["inserir", mundo.contaDonoA],
      ["alterar", mundo.contaDonoA],
    ]);
  });

  it("a empresa vem da sessão: um empresa_id no formulário não muda a outra empresa", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await postarLogado(s, "/painel/secretaria", { ...VALIDO, empresa_id: empB });
    expect(r.statusCode).toBe(303);
    expect(await configNoBanco(empB)).toEqual([]);
    expect(await configNoBanco(empA)).toHaveLength(1);
    const b = await entrarComo(w, EMAIL_DONO_B);
    expect((await obter(b, "/painel/secretaria")).body).not.toContain('value="Ana"');
  });

  it.each([
    ["nome vazio", { nome_atendente: "  " }, "Dê um nome à atendente."],
    ["nome com número", { nome_atendente: "Ana2" }, "Use só letras, espaço, hífen e apóstrofo"],
    ["nome com sinal", { nome_atendente: "A<na>" }, "Use só letras, espaço, hífen e apóstrofo"],
    ["nome longo", { nome_atendente: "A".repeat(41) }, "no máximo 40 letras"],
    ["tom desconhecido", { tom: "gritado" }, "Escolha o tom da conversa."],
    ["tom ausente", { tom: "" }, "Escolha o tom da conversa."],
    ["preços sem escolha", { informar_precos: "" }, "Escolha se a secretária informa preços."],
    [
      "informações longas",
      { informacoes_negocio: "x".repeat(4001) },
      "Use no máximo 4.000 letras.",
    ],
    [
      "informações com controle",
      { informacoes_negocio: "a\u0007b" },
      "Use só letras, números e pontuação.",
    ],
  ])("recusa com mensagem e não grava: %s", async (_nome, troca, mensagem) => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await postarLogado(s, "/painel/secretaria", { ...VALIDO, ...troca });
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain(mensagem);
    expect(await configNoBanco(empA)).toEqual([]);
    expect(await auditoriaDaConfig(empA)).toEqual([]);
  });

  it("o que o dono digitou volta escapado na tela (sem XSS)", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await postarLogado(s, "/painel/secretaria", {
      ...VALIDO,
      nome_atendente: '"><script>alert(1)</script>',
    });
    expect(r.statusCode).toBe(400);
    expect(r.body).not.toContain("<script>alert(1)</script>");
    expect(r.body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");

    await postarLogado(s, "/painel/secretaria", {
      ...VALIDO,
      informacoes_negocio: "<img src=x onerror=alert(1)>",
    });
    const g = await obter(s, "/painel/secretaria");
    expect(g.body).not.toContain("<img src=x");
    expect(g.body).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});

describe("T1 mensagem fixa de chamar o dono", () => {
  it("a tela mostra, só para leitura, a mensagem do tom salvo", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    expect((await obter(s, "/painel/secretaria")).body).toContain(MENSAGEM_CHAMAR_DONO.informal);
    await postarLogado(s, "/painel/secretaria", { ...VALIDO, tom: "formal" });
    const g = await obter(s, "/painel/secretaria");
    expect(g.body).toContain(MENSAGEM_CHAMAR_DONO.formal);
    expect(g.body).not.toContain(MENSAGEM_CHAMAR_DONO.informal);
  });

  it.each(["informal", "formal"] as const)(
    "o texto mostrado é o mesmo que a secretária entrega ao cliente (tom %s)",
    async (tom) => {
      await w.s.config.salvarConfigSecretaria(empA, w.db.ator, {
        nomeAtendente: "Ana",
        tom,
        informarPrecos: true,
        informacoesNegocio: null,
      });
      // O modelo falha na autenticação: a secretária chama o dono e entrega a mensagem fixa.
      w.usar([erroDoModelo("autenticacao", 401)]);
      const secretaria = w.servidor.app.painel.secretaria;
      expect(secretaria).not.toBeNull();
      const r = await secretaria?.receber({
        empresaId: empA,
        canal: "simulador",
        telefone: telefoneTeste(7),
        texto: "oi",
      });
      expect(r).toMatchObject({ situacao: "respondida", respostas: [MENSAGEM_CHAMAR_DONO[tom]] });
    },
  );
});
