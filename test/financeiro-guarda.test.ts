import type { FastifyInstance, RouteOptions } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ErroFinanceiro } from "../src/db/financeiro.ts";
import { parseContaId } from "../src/dominio/conta-id.ts";
import { parseEmpresaId } from "../src/dominio/empresa-id.ts";
import type { Papel } from "../src/dominio/papel.ts";
import { csrfDaSessao } from "../src/seguranca/csrf.ts";
import { gerarToken, hashToken } from "../src/seguranca/token.ts";
import { tratadorDeErroDoFinanceiro } from "../src/web/financeiro-comum.ts";
import { exigirFinanceiro, solicitanteDaRequisicao } from "../src/web/guarda-financeiro.ts";
import { paginaErro, paginaNaoEncontrada } from "../src/web/layout.ts";
import { navegacaoDoPainel } from "../src/web/navegacao.ts";
import type { DadosSessao, SessaoAtual } from "../src/web/sessao.ts";
import { criarServidorDeTeste, obter, postarForm, type ServidorDeTeste } from "./ajudantes/web.ts";

/**
 * Fatia 2.5b-1, etapa 2: a guarda do financeiro (R15 na porta). G1 a G7, sem banco: o servidor usa
 * uma consulta de sessão falsa (como `web-guardas.test.ts`) e as rotas da etapa 2 são "em construção".
 *
 * Nota de leitura: o funcionário recebe, em TODA rota `/painel/financeiro*`, o MESMO 404 de um
 * endereço que não existe (com 403 ele descobriria que a página existe).
 */

const EMPRESA = parseEmpresaId("0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d90");
const CONTA = parseContaId("0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d91");
const UUID_FIXO = "0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d99";
const INEXISTENTE = "/painel/endereco-que-nao-existe";

type Perfil = "dono" | "funcionario" | "admin_atuando" | "admin_sem_empresa";

function dados(perfil: Perfil): DadosSessao {
  const papel: Papel =
    perfil === "dono" ? "dono" : perfil === "funcionario" ? "funcionario" : "admin_axiordos";
  return {
    contaId: CONTA,
    papel,
    nome: "Fulana",
    email: "fulana@exemplo.com",
    empresaId: papel === "admin_axiordos" ? null : EMPRESA,
    empresaAtuacaoId: perfil === "admin_atuando" ? EMPRESA : null,
    expiraEm: new Date(Date.now() + 3600_000),
  };
}

const sessoes = new Map<string, DadosSessao>();
const coletadas: {
  method: string;
  url: string;
  preHandler: RouteOptions["preHandler"];
  rota: RouteOptions;
}[] = [];
let s: ServidorDeTeste;

beforeAll(async () => {
  s = await criarServidorDeTeste({
    buscarSessao: async (tokenHash) => sessoes.get(tokenHash.toString("hex")) ?? null,
    aoRegistrarRota: (rota) => {
      for (const method of [rota.method].flat()) {
        coletadas.push({ method, url: rota.url, preHandler: rota.preHandler, rota });
      }
    },
    registrarRotas: (app: FastifyInstance) => {
      // Rota de teste com a guarda: devolve o solicitante que a guarda entregou.
      app.get("/teste/guarda-dos-valores", { preHandler: exigirFinanceiro }, async (req) =>
        JSON.stringify(solicitanteDaRequisicao(req)),
      );
      // Mesmo tratador de erro do plugin do financeiro, com rotas que falham.
      app.register(async (escopo) => {
        escopo.setErrorHandler(tratadorDeErroDoFinanceiro);
        escopo.get("/teste/erro-sem-acesso", { preHandler: exigirFinanceiro }, async () => {
          throw new ErroFinanceiro("sem_acesso");
        });
        escopo.get("/teste/erro-interno", { preHandler: exigirFinanceiro }, async () => {
          throw new ErroFinanceiro("erro_interno", { cause: new Error("segredo do banco") });
        });
        escopo.get("/teste/erro-qualquer", { preHandler: exigirFinanceiro }, async () => {
          throw new Error("segredo do banco");
        });
      });
    },
  });
});
afterAll(async () => {
  await s.fechar();
});

/** Passa a ser este "navegador" (cookie de sessão); `null` = sem sessão. Devolve o token. */
function como(perfil: Perfil | null): string | null {
  if (perfil === null) {
    s.cookies.definir(s.config.cookieSessao.nome, "");
    return null;
  }
  const token = gerarToken();
  sessoes.set(hashToken(token).toString("hex"), dados(perfil));
  s.cookies.definir(s.config.cookieSessao.nome, token);
  return token;
}

function comUuid(url: string): string {
  return url.replace(/:[A-Za-z]+/g, UUID_FIXO);
}

/** As rotas do financeiro, sem repetição, como `{ método, url }` (HEAD automático fica de fora). */
function rotasDoFinanceiro(): {
  method: string;
  url: string;
  preHandler: unknown;
  rota: RouteOptions;
}[] {
  return coletadas.filter((r) => /financeiro/i.test(r.url) && r.method !== "HEAD");
}

async function cabeca(url: string) {
  const cookie = s.cookies.cabecalho();
  return s.app.inject({ method: "HEAD", url, headers: cookie ? { cookie } : {} });
}

/** O que importa para o "idêntico byte a byte": status, cabeçalhos (sem data) e corpo. */
function impressao(r: { statusCode: number; headers: Record<string, unknown>; body: string }) {
  const { date: _data, ...cabecalhos } = r.headers;
  return { status: r.statusCode, cabecalhos, corpo: r.body };
}

describe("G1 toda rota do financeiro tem a guarda", () => {
  it("há pelo menos 33 pares método+url (17 GET e 16 POST) e todos levam exigirFinanceiro", () => {
    const rotas = rotasDoFinanceiro();
    const pares = new Set(rotas.map((r) => `${r.method} ${r.url}`));
    expect(pares.size).toBeGreaterThanOrEqual(33);
    expect(rotas.filter((r) => r.method === "GET")).toHaveLength(17);
    expect(rotas.filter((r) => r.method === "POST")).toHaveLength(16);
    for (const r of rotas) {
      expect([r.preHandler].flat(), `${r.method} ${r.url}`).toContain(exigirFinanceiro);
    }
  });

  it("a guarda é o PRIMEIRO preHandler e nenhuma rota tem gancho próprio que rode antes dela", () => {
    for (const r of rotasDoFinanceiro()) {
      const rotulo = `${r.method} ${r.url}`;
      expect([r.preHandler].flat()[0], `${rotulo}: primeiro preHandler`).toBe(exigirFinanceiro);
      expect(r.rota.onRequest, `${rotulo}: onRequest próprio`).toBeUndefined();
      expect(r.rota.preParsing, `${rotulo}: preParsing próprio`).toBeUndefined();
      expect(r.rota.preValidation, `${rotulo}: preValidation próprio`).toBeUndefined();
    }
  });

  it("as 33 rotas combinadas no plano estão todas lá", () => {
    const esperadas = [
      "GET /painel/financeiro",
      "GET /painel/financeiro/entrou",
      "POST /painel/financeiro/entrou",
      "GET /painel/financeiro/saiu",
      "POST /painel/financeiro/saiu",
      "GET /painel/financeiro/receber/:agendamentoId",
      "POST /painel/financeiro/receber/:agendamentoId",
      "GET /painel/financeiro/pagar/fixa/:contaFixaId",
      "POST /painel/financeiro/pagar/fixa/:contaFixaId",
      "GET /painel/financeiro/pagar/conta/:contaId",
      "POST /painel/financeiro/pagar/conta/:contaId",
      "GET /painel/financeiro/mes",
      "GET /painel/financeiro/desfazer/:lancamentoId",
      "POST /painel/financeiro/desfazer/:lancamentoId",
      "GET /painel/financeiro/resultado",
      "GET /painel/financeiro/ajustes",
      "GET /painel/financeiro/ajustes/fixas/nova",
      "POST /painel/financeiro/ajustes/fixas/nova",
      "GET /painel/financeiro/ajustes/fixas/:contaFixaId",
      "POST /painel/financeiro/ajustes/fixas/:contaFixaId",
      "POST /painel/financeiro/ajustes/fixas/:contaFixaId/ativa",
      "GET /painel/financeiro/ajustes/contas/nova",
      "POST /painel/financeiro/ajustes/contas/nova",
      "GET /painel/financeiro/ajustes/contas/:contaId",
      "POST /painel/financeiro/ajustes/contas/:contaId",
      "POST /painel/financeiro/ajustes/contas/:contaId/cancelar",
      "GET /painel/financeiro/ajustes/tipos",
      "POST /painel/financeiro/ajustes/tipos/novo",
      "GET /painel/financeiro/ajustes/tipos/:categoriaId",
      "POST /painel/financeiro/ajustes/tipos/:categoriaId",
      "POST /painel/financeiro/ajustes/tipos/:categoriaId/ativa",
      "GET /painel/financeiro/ajustes/taxa",
      "POST /painel/financeiro/ajustes/taxa",
    ];
    const achadas = new Set(rotasDoFinanceiro().map((r) => `${r.method} ${r.url}`));
    expect([...achadas].sort()).toEqual([...esperadas].sort());
  });
});

describe("G2 o funcionário recebe o mesmo 404 de um endereço que não existe", () => {
  it("GET e HEAD em toda rota: mesmo status, cabeçalhos e corpo", async () => {
    como("funcionario");
    const modeloGet = impressao(await obter(s, INEXISTENTE));
    const modeloHead = impressao(await cabeca(INEXISTENTE));
    expect(modeloGet.status).toBe(404);
    for (const r of rotasDoFinanceiro().filter((x) => x.method === "GET")) {
      const url = comUuid(r.url);
      expect(impressao(await obter(s, url)), `GET ${url}`).toEqual(modeloGet);
      expect(impressao(await cabeca(url)), `HEAD ${url}`).toEqual(modeloHead);
    }
  });

  it("GET com parâmetros de query também é o mesmo 404 (nada vaza pela URL)", async () => {
    como("funcionario");
    const modelo = impressao(await obter(s, `${INEXISTENTE}?dia=2026-12-01&ok=entrou`));
    for (const url of [
      "/painel/financeiro?dia=2026-12-01&ok=entrou",
      "/painel/financeiro/mes?mes=2026-12",
    ]) {
      expect(impressao(await obter(s, url)), url).toEqual(modelo);
    }
  });

  it("POST com o _csrf da sessão dele: o mesmo 404", async () => {
    const token = como("funcionario");
    const csrf = csrfDaSessao(token ?? "");
    const modelo = impressao(await postarForm(s, INEXISTENTE, { _csrf: csrf }));
    expect(modelo.status).toBe(404);
    const postadas = rotasDoFinanceiro().filter((x) => x.method === "POST");
    expect(postadas.length).toBeGreaterThan(0);
    for (const r of postadas) {
      const url = comUuid(r.url);
      const resposta = await postarForm(s, url, { _csrf: csrf, valor: "80,00", forma: "pix" });
      expect(impressao(resposta), `POST ${url}`).toEqual(modelo);
    }
  });

  it("POST sem _csrf: a resposta não revela a rota (igual à de um endereço que não existe)", async () => {
    como("funcionario");
    const modelo = impressao(await postarForm(s, INEXISTENTE, {}));
    for (const r of rotasDoFinanceiro().filter((x) => x.method === "POST")) {
      const url = comUuid(r.url);
      expect(impressao(await postarForm(s, url, {})), `POST ${url}`).toEqual(modelo);
    }
  });
});

describe("G3 o 404 é o do sistema, byte a byte", () => {
  it("o corpo para o funcionário é paginaNaoEncontrada(), igual ao texto antigo do 404", async () => {
    como("funcionario");
    const r = await obter(s, "/painel/financeiro");
    expect(r.statusCode).toBe(404);
    expect(r.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(r.body).toBe(paginaNaoEncontrada());
    expect(paginaNaoEncontrada()).toBe(
      paginaErro(404, "Página não encontrada", "O endereço não existe ou foi movido."),
    );
    expect((await obter(s, INEXISTENTE)).body).toBe(paginaNaoEncontrada());
  });
});

describe("G4 sem sessão", () => {
  it("todo GET vai para /entrar e nenhum POST dá 200", async () => {
    como(null);
    for (const r of rotasDoFinanceiro()) {
      const url = comUuid(r.url);
      if (r.method === "GET") {
        const resposta = await obter(s, url);
        expect(resposta.statusCode, `GET ${url}`).toBe(303);
        expect(resposta.headers.location).toBe("/entrar");
        const head = await cabeca(url);
        expect(head.statusCode, `HEAD ${url}`).toBe(303);
        expect(head.headers.location).toBe("/entrar");
      } else {
        const resposta = await postarForm(s, url, { _csrf: "falso" });
        expect(resposta.statusCode, `POST ${url}`).not.toBe(200);
        expect(resposta.statusCode).toBe(403);
      }
    }
  });
});

describe("G5 administrador sem empresa em atuação", () => {
  it("GET, HEAD e POST (com _csrf) vão para /admin", async () => {
    const token = como("admin_sem_empresa");
    const csrf = csrfDaSessao(token ?? "");
    for (const r of rotasDoFinanceiro()) {
      const url = comUuid(r.url);
      if (r.method === "GET") {
        const g = await obter(s, url);
        expect([g.statusCode, g.headers.location], `GET ${url}`).toEqual([303, "/admin"]);
        const h = await cabeca(url);
        expect([h.statusCode, h.headers.location], `HEAD ${url}`).toEqual([303, "/admin"]);
      } else {
        const p = await postarForm(s, url, { _csrf: csrf });
        expect([p.statusCode, p.headers.location], `POST ${url}`).toEqual([303, "/admin"]);
      }
    }
  });
});

describe("G6 dono e administrador atuando passam pela guarda", () => {
  it("o dono recebe 200 e o solicitante certo (empresa da sessão, nunca da URL)", async () => {
    como("dono");
    const r = await obter(
      s,
      "/teste/guarda-dos-valores?empresa=00000000-0000-7000-8000-000000000001",
    );
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ contaId: CONTA, papel: "dono", empresaId: EMPRESA });
  });

  it("o administrador atuando recebe 200 com a empresa em que atua", async () => {
    como("admin_atuando");
    const r = await obter(s, "/teste/guarda-dos-valores");
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body)).toEqual({
      contaId: CONTA,
      papel: "admin_axiordos",
      empresaId: EMPRESA,
    });
  });

  it("o funcionário e o administrador sem empresa não passam pela mesma rota", async () => {
    como("funcionario");
    const f = await obter(s, "/teste/guarda-dos-valores");
    expect(f.statusCode).toBe(404);
    expect(f.body).toBe(paginaNaoEncontrada());
    como("admin_sem_empresa");
    const a = await obter(s, "/teste/guarda-dos-valores");
    expect([a.statusCode, a.headers.location]).toEqual([303, "/admin"]);
  });

  it("sem sessão: /entrar", async () => {
    como(null);
    const r = await obter(s, "/teste/guarda-dos-valores");
    expect([r.statusCode, r.headers.location]).toEqual([303, "/entrar"]);
  });
});

describe("G6b tratador de erro do financeiro", () => {
  it("sem_acesso vira o 404 do sistema", async () => {
    como("dono");
    const r = await obter(s, "/teste/erro-sem-acesso");
    expect(r.statusCode).toBe(404);
    expect(r.body).toBe(paginaNaoEncontrada());
  });

  it("qualquer outro erro cai no tratador raiz: 500 'Algo deu errado', sem texto do erro", async () => {
    como("dono");
    for (const url of ["/teste/erro-interno", "/teste/erro-qualquer"]) {
      const r = await obter(s, url);
      expect(r.statusCode, url).toBe(500);
      expect(r.body, url).toBe(paginaErro(500, "Algo deu errado", "Tente de novo em instantes."));
      expect(r.body).not.toContain("segredo");
      expect(r.body).not.toContain("erro_interno");
    }
  });
});

describe("G7 menu", () => {
  const sessao = (perfil: Perfil): SessaoAtual => ({
    ...dados(perfil),
    tokenHash: Buffer.alloc(32),
  });
  const textos = (perfil: Perfil, ligado: boolean) =>
    navegacaoDoPainel(sessao(perfil), ligado).map((l) => l.texto);

  it("dono sem pagamento ligado: Início, Financeiro, depois o resto, sem Pagamento", () => {
    const t = textos("dono", false);
    expect(t.slice(0, 2)).toEqual(["Início", "Financeiro"]);
    expect(t).toHaveLength(10);
    expect(t).not.toContain("Pagamento");
    expect(navegacaoDoPainel(sessao("dono"), false)[1]?.href).toBe("/painel/financeiro");
  });

  it("dono com pagamento ligado: Pagamento logo depois de Financeiro", () => {
    const t = textos("dono", true);
    expect(t.slice(0, 3)).toEqual(["Início", "Financeiro", "Pagamento"]);
    expect(t).toHaveLength(11);
    expect(navegacaoDoPainel(sessao("dono"), true)[2]?.href).toBe("/painel/pagamento");
  });

  it("administrador atuando: Empresas, Início, Financeiro, depois o resto, com ou sem pagamento", () => {
    const sem = textos("admin_atuando", false);
    expect(sem.slice(0, 3)).toEqual(["Empresas", "Início", "Financeiro"]);
    expect(sem).toHaveLength(11);
    const com = textos("admin_atuando", true);
    expect(com).toHaveLength(11);
    expect(com).not.toContain("Pagamento");
  });

  it("funcionário: nenhum link, com ou sem pagamento ligado", () => {
    expect(navegacaoDoPainel(sessao("funcionario"), false)).toEqual([]);
    expect(navegacaoDoPainel(sessao("funcionario"), true)).toEqual([]);
  });
});
