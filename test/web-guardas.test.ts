import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseContaId } from "../src/dominio/conta-id.ts";
import { parseEmpresaId } from "../src/dominio/empresa-id.ts";
import type { Papel } from "../src/dominio/papel.ts";
import { gerarToken, hashToken } from "../src/seguranca/token.ts";
import { exigirPapel, exigirSessao, sessaoDaRequisicao } from "../src/web/guardas.ts";
import { type DadosSessao, empresaEfetiva } from "../src/web/sessao.ts";
import { criarServidorDeTeste, obter, type ServidorDeTeste } from "./ajudantes/web.ts";

const EMPRESA = parseEmpresaId("0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d90");
const CONTA = parseContaId("0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d91");

function dados(papel: Papel): DadosSessao {
  return {
    contaId: CONTA,
    papel,
    nome: "Fulana",
    email: "fulana@exemplo.com",
    empresaId: papel === "admin_axiordos" ? null : EMPRESA,
    empresaAtuacaoId: null,
    expiraEm: new Date(Date.now() + 3600_000),
  };
}

const sessoes = new Map<string, DadosSessao>();
let consultas = 0;
let s: ServidorDeTeste;

beforeAll(async () => {
  s = await criarServidorDeTeste({
    buscarSessao: async (tokenHash) => {
      consultas++;
      return sessoes.get(tokenHash.toString("hex")) ?? null;
    },
    registrarRotas: (app) => {
      app.get(
        "/teste/painel",
        { preHandler: exigirSessao },
        async (req) => sessaoDaRequisicao(req).papel,
      );
      app.get(
        "/teste/admin",
        { preHandler: exigirPapel("admin_axiordos") },
        async (req) => sessaoDaRequisicao(req).papel,
      );
      app.get("/teste/sem-guarda", async (req) => sessaoDaRequisicao(req).papel);
    },
  });
});
afterAll(async () => {
  await s.fechar();
});

function entrarComo(papel: Papel): string {
  const token = gerarToken();
  sessoes.set(hashToken(token).toString("hex"), dados(papel));
  return token;
}

async function comToken(url: string, token: string | undefined) {
  s.cookies.definir(s.config.cookieSessao.nome, token ?? "");
  return obter(s, url);
}

describe("guardas de sessão e papel", () => {
  it("A3: sem sessão, redireciona para /entrar", async () => {
    for (const url of ["/teste/painel", "/teste/admin"]) {
      const r = await comToken(url, undefined);
      expect(r.statusCode, url).toBe(303);
      expect(r.headers.location).toBe("/entrar");
    }
  });

  it("L8: cookie aleatório ou adulterado vai para /entrar, sem 500 e sem chamar o banco com lixo", async () => {
    const antes = consultas;
    for (const lixo of ["lixo", "a".repeat(200), `${gerarToken()}x`]) {
      const r = await comToken("/teste/painel", lixo);
      expect(r.statusCode).toBe(303);
    }
    expect(consultas).toBe(antes);
    const desconhecido = await comToken("/teste/painel", gerarToken());
    expect(desconhecido.statusCode).toBe(303);
    expect(
      desconhecido.cookies.some((c) => c.name === s.config.cookieSessao.nome && c.value === ""),
    ).toBe(true);
  });

  it("sessão válida passa; a sessão é carregada uma vez por requisição", async () => {
    const token = entrarComo("dono");
    const antes = consultas;
    const r = await comToken("/teste/painel", token);
    expect(r.statusCode).toBe(200);
    expect(r.body).toBe("dono");
    expect(consultas).toBe(antes + 1);
  });

  it("A2: dono e funcionário recebem 403 em rota de admin; admin passa", async () => {
    for (const papel of ["dono", "funcionario"] as const) {
      const r = await comToken("/teste/admin", entrarComo(papel));
      expect(r.statusCode, papel).toBe(403);
      expect(r.body).toContain("Acesso negado");
    }
    const r = await comToken("/teste/admin", entrarComo("admin_axiordos"));
    expect(r.statusCode).toBe(200);
  });

  it("rota sem guarda falha fechada (500), não devolve página sem dono", async () => {
    const r = await comToken("/teste/sem-guarda", entrarComo("dono"));
    expect(r.statusCode).toBe(500);
  });

  it("empresaEfetiva: a da conta, ou a de atuação para o admin", () => {
    const base = { ...dados("dono"), tokenHash: Buffer.alloc(32) };
    expect(empresaEfetiva(base)).toBe(EMPRESA);
    expect(empresaEfetiva({ ...base, papel: "admin_axiordos", empresaId: null })).toBeNull();
    expect(
      empresaEfetiva({
        ...base,
        papel: "admin_axiordos",
        empresaId: null,
        empresaAtuacaoId: EMPRESA,
      }),
    ).toBe(EMPRESA);
  });
});
