import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { salvarTema } from "../src/db/aparencia.ts";
import { type CorHex, lerCor, TEMA_PADRAO } from "../src/dominio/aparencia.ts";
import { parseContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  type Ambiente,
  abrirAmbiente,
  contaComSenha,
  entrarComSucesso,
  fecharAmbiente,
  limparBanco,
  novoNavegador,
  postarLogado,
} from "./ajudantes/acesso.ts";
import { criarEmpresa } from "./ajudantes/banco.ts";
import { semearLink } from "./ajudantes/link.ts";
import { obter, type ServidorDeTeste } from "./ajudantes/web.ts";

// A1 (PR A): a folha da cor, a marcação das molduras e o isolamento entre empresas, pelas rotas reais.
let a: Ambiente;
let empA: EmpresaId;
let empB: EmpresaId;
let linkA: string;
let linkB: string;

const LINK_FOLHA_AMARELA = 'href="/tema/v1/ffd400.css"';
const ESTILO_DELICADO = 'data-estilo="delicado"';
const ESTILO_FIRME = 'data-estilo="firme"';

beforeAll(async () => {
  a = await abrirAmbiente();
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparBanco(a);
  empA = await criarEmpresa(a.dono, "Salão da Ju");
  empB = await criarEmpresa(a.dono, "Oficina do Beto");
  const contaA = parseContaId(
    await contaComSenha(a.dono, {
      email: "dono@a.test",
      empresaId: empA,
      papel: "dono",
      nome: "Dona Ju",
    }),
  );
  await contaComSenha(a.dono, {
    email: "dono@b.test",
    empresaId: empB,
    papel: "dono",
    nome: "Beto",
  });
  await salvarTema(empA, contaA, { estilo: "delicado", cor: lerCor("#ffd400") as CorHex });
  linkA = await semearLink(a.dono, empA);
  linkB = await semearLink(a.dono, empB);
});

async function logadoComo(email: string): Promise<ServidorDeTeste> {
  const s = novoNavegador(a.s);
  await entrarComSucesso(s, email);
  return s;
}

describe("A1.10 folha da cor: GET /tema/v1/<rrggbb>.css", () => {
  it("devolve a folha com cache imutável e só variáveis da paleta", async () => {
    const r = await obter(a.s, "/tema/v1/8a6f5a.css");
    expect(r.statusCode).toBe(200);
    expect(String(r.headers["content-type"])).toContain("text/css");
    expect(r.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(r.body).toMatch(/^:root\{(--[a-z-]+:(#[0-9a-f]{6}|transparent);)+\}$/);
    expect(r.body).toContain("--marca:#8a6f5a;");
    expect(r.body).toContain("--marca-texto:#806754;");
  });

  it.each([
    "/tema/v1/8A6F5A.css",
    "/tema/v1/fff.css",
    "/tema/v1/8a6f5a00.css",
    "/tema/v1/8a6f5a",
    "/tema/v1/zzzzzz.css",
    "/tema/v1/8a6f5a.css%0a",
    "/tema/v1/fff;%7Dbody%7B.css",
    "/tema/v1/..%2f8a6f5a.css",
    "/tema/v2/8a6f5a.css",
  ])("%s é o 404 do sistema, sem copiar a entrada", async (url) => {
    const r = await obter(a.s, url);
    const naoExiste = await obter(a.s, "/nao-existe-de-verdade");
    expect(r.statusCode).toBe(404);
    expect(r.body).toBe(naoExiste.body);
    expect(r.body).not.toContain("body{");
    expect(r.body).not.toContain("fff;");
  });
});

describe("A1.11 molduras: cada empresa recebe o próprio tema", () => {
  it("a página de entrada e a 404 saem no Firme, sem folha de cor", async () => {
    const entrada = await obter(a.s, "/entrar");
    expect(entrada.body).toContain(ESTILO_FIRME);
    expect(entrada.body).not.toContain("/tema/v1/");
    const naoExiste = await obter(a.s, "/nao-existe-de-verdade");
    expect(naoExiste.body).toContain(ESTILO_FIRME);
    expect(naoExiste.body).not.toContain("/tema/v1/");
  });

  it("o dono de A vê o Delicado com a cor amarela no painel", async () => {
    const s = await logadoComo("dono@a.test");
    const r = await obter(s, "/painel");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain(ESTILO_DELICADO);
    expect(r.body).toContain(LINK_FOLHA_AMARELA);
  });

  it("o dono de B (Firme sem cor) não recebe nada da empresa A", async () => {
    const s = await logadoComo("dono@b.test");
    const r = await obter(s, "/painel");
    expect(r.body).toContain(ESTILO_FIRME);
    expect(r.body).not.toContain("/tema/v1/");
    expect(r.body).not.toContain("ffd400");
  });

  it("funcionário de A vê o tema de A", async () => {
    await contaComSenha(a.dono, {
      email: "func@a.test",
      empresaId: empA,
      papel: "funcionario",
      nome: "Func",
    });
    const s = await logadoComo("func@a.test");
    const r = await obter(s, "/painel");
    expect(r.body).toContain(LINK_FOLHA_AMARELA);
  });

  it("admin Axiordos sem atuação vê o padrão; atuando em A, vê o tema de A", async () => {
    await contaComSenha(a.dono, {
      email: "admin@axiordos.test",
      papel: "admin_axiordos",
      nome: "Admin",
    });
    const s = await logadoComo("admin@axiordos.test");
    const semAtuar = await obter(s, "/admin");
    expect(semAtuar.body).toContain(ESTILO_FIRME);
    const atuando = await postarLogado(s, "/admin/atuar", { empresa_id: empA });
    expect(atuando.statusCode).toBe(303);
    const painel = await obter(s, "/painel");
    expect(painel.body).toContain(LINK_FOLHA_AMARELA);
  });

  it("página pública de cada empresa sai com o próprio tema", async () => {
    const pa = await obter(a.s, `/agendar/${linkA}`);
    expect(pa.statusCode).toBe(200);
    expect(pa.body).toContain(ESTILO_DELICADO);
    expect(pa.body).toContain(LINK_FOLHA_AMARELA);

    const pb = await obter(a.s, `/agendar/${linkB}`);
    expect(pb.statusCode).toBe(200);
    expect(pb.body).toContain(ESTILO_FIRME);
    expect(pb.body).not.toContain("/tema/v1/");
  });

  it("depois de voltar ao padrão, o painel de A volta a sair sem folha", async () => {
    await salvarTema(
      empA,
      parseContaId(
        await contaComSenha(a.dono, { email: "x@a.test", empresaId: empA, papel: "funcionario" }),
      ),
      TEMA_PADRAO,
    );
    const s = await logadoComo("dono@a.test");
    const r = await obter(s, "/painel");
    expect(r.body).toContain(ESTILO_FIRME);
    expect(r.body).not.toContain("/tema/v1/");
  });
});

describe("A1.16 Delicado sem cor e páginas de marcar do link", () => {
  it("Delicado sem cor escolhida usa a terracota padrão do estilo", async () => {
    await salvarTema(
      empB,
      parseContaId(
        await contaComSenha(a.dono, { email: "y@b.test", empresaId: empB, papel: "funcionario" }),
      ),
      {
        estilo: "delicado",
        cor: null,
      },
    );
    const s = await logadoComo("dono@b.test");
    const r = await obter(s, "/painel");
    expect(r.body).toContain(ESTILO_DELICADO);
    expect(r.body).toContain('href="/tema/v1/8a6f5a.css"');
  });
});
