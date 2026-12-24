import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { lerTema, salvarTema } from "../src/db/aparencia.ts";
import { CORES_SUGERIDAS, type CorHex, lerCor, TEMA_PADRAO } from "../src/dominio/aparencia.ts";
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
import { obter, postarForm, type ServidorDeTeste } from "./ajudantes/web.ts";

// A1 (PR B): a tela Aparência, a prévia (que não grava), a publicação, o nome no cabeçalho e a página de
// exemplo, pelas rotas reais. Quem não configura (funcionário) recebe 403 em todas as rotas.
let a: Ambiente;
let empA: EmpresaId;
let empB: EmpresaId;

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
    nome: "Seu Beto",
  });
  await contaComSenha(a.dono, {
    email: "func@a.test",
    empresaId: empA,
    papel: "funcionario",
    nome: "Funcionária",
  });
  await salvarTema(empA, contaA, TEMA_PADRAO);
});

async function logadoComo(email: string): Promise<ServidorDeTeste> {
  const s = novoNavegador(a.s);
  await entrarComSucesso(s, email);
  return s;
}

const cor = (hex: string): CorHex => lerCor(hex) as CorHex;

describe("A1.14 navegação e cabeçalho", () => {
  it("o dono vê o item Aparência na navegação, e o nome do negócio no lugar do logo", async () => {
    const s = await logadoComo("dono@a.test");
    const r = await obter(s, "/painel");
    expect(r.body).toContain('<a class="ax-cab-link" href="/painel/aparencia">Aparência</a>');
    expect(r.body).toContain('<span class="ax-cab-negocio">Salão da Ju</span>');
    expect(r.body).not.toContain('class="ax-cab-logo"');
    // O rodapé segue com a Axiordos.
    expect(r.body).toContain('<footer class="ax-rodape"><span>Axiordos</span></footer>');
  });

  it("fora de empresa (entrada) o cabeçalho segue com o logo", async () => {
    const r = await obter(a.s, "/entrar");
    expect(r.body).toContain('class="ax-cab-logo"');
    expect(r.body).not.toContain("ax-cab-negocio");
  });

  it("o funcionário não vê links de configuração, nem o Aparência", async () => {
    const s = await logadoComo("func@a.test");
    const r = await obter(s, "/painel");
    expect(r.body).not.toContain("/painel/aparencia");
  });
});

describe("A1.15 tela Aparência (GET)", () => {
  it("mostra o publicado, o seletor e as oito cores prontas", async () => {
    const s = await logadoComo("dono@a.test");
    const r = await obter(s, "/painel/aparencia");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Publicado agora: <strong>Firme</strong>, cor padrão do estilo.");
    expect(r.body).toContain('type="color" name="cor"');
    expect(r.body.match(/class="pn-cor-escolha"/g)).toHaveLength(8);
    expect(r.body).toContain('action="/painel/aparencia/padrao"');
  });

  it("a prévia mostra o tema pedido e não grava nada", async () => {
    const s = await logadoComo("dono@a.test");
    const r = await obter(s, "/painel/aparencia?estilo=delicado&cor=%23e53935");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Você está vendo uma prévia. Nada mudou ainda.");
    expect(r.body).toContain('data-estilo="delicado"');
    expect(r.body).toContain('href="/tema/v1/e53935.css"');
    // Vermelho não dá letra branca com 4,5: a tela avisa o ajuste.
    expect(r.body).toContain("Ajustamos um pouco a cor para as letras ficarem legíveis.");
    expect(await lerTema(empA)).toEqual(TEMA_PADRAO);
  });

  it("prévia inválida: 400 com o publicado e a mensagem fixa, sem ecoar o valor", async () => {
    const s = await logadoComo("dono@a.test");
    for (const url of [
      "/painel/aparencia?estilo=delicado&cor=zzqq",
      "/painel/aparencia?estilo=%3Cb%3Eqqq&cor=%23ffd400",
      "/painel/aparencia?estilo=delicado&cor=%23ffd400%3B%7D",
      "/painel/aparencia?cor=%23ffd400",
    ]) {
      const r = await obter(s, url);
      expect(r.statusCode, url).toBe(400);
      expect(r.body, url).toContain("Escolha uma cor da lista ou pelo seletor.");
      expect(r.body, url).not.toContain("zzqq");
      expect(r.body, url).not.toContain("qqq");
      expect(r.body, url).not.toContain("<b>");
    }
  });

  it("a página de exemplo do cliente usa o nome real e não lê a agenda", async () => {
    const s = await logadoComo("dono@a.test");
    const r = await obter(s, "/painel/aparencia/cliente?estilo=delicado&cor=%23ffd400");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('<h1 class="ax-titulo">Salão da Ju</h1>');
    expect(r.body).toContain("Prévia: só você vê esta página.");
    expect(r.body).toContain('href="/tema/v1/ffd400.css"');
    expect(r.body).toContain('data-estilo="delicado"');
    expect(await lerTema(empA)).toEqual(TEMA_PADRAO);
  });

  it("cada dono vê o próprio nome e o próprio tema", async () => {
    const s = await logadoComo("dono@b.test");
    const r = await obter(s, "/painel/aparencia/cliente");
    expect(r.body).toContain("Oficina do Beto");
    expect(r.body).not.toContain("Salão da Ju");
  });
});

describe("A1.16 publicação (POST)", () => {
  it("publica estilo e cor (aceita maiúsculas), grava e o painel passa a usar o tema", async () => {
    const s = await logadoComo("dono@a.test");
    const p = await postarLogado(s, "/painel/aparencia", { estilo: "delicado", cor: "#FFD400" });
    expect(p.statusCode).toBe(303);
    expect(p.headers.location).toBe("/painel/aparencia?ok=aparencia");
    expect(await lerTema(empA)).toEqual({ estilo: "delicado", cor: cor("#ffd400") });

    const painel = await obter(s, "/painel");
    expect(painel.body).toContain('data-estilo="delicado"');
    expect(painel.body).toContain('href="/tema/v1/ffd400.css"');

    const ok = await obter(s, "/painel/aparencia?ok=aparencia");
    expect(ok.body).toContain("A aparência foi salva.");
  });

  it("cor ausente com estilo válido grava o estilo com cor nula", async () => {
    const s = await logadoComo("dono@a.test");
    const p = await postarLogado(s, "/painel/aparencia", { estilo: "delicado" });
    expect(p.statusCode).toBe(303);
    expect(await lerTema(empA)).toEqual({ estilo: "delicado", cor: null });
  });

  it.each([
    { estilo: "delicado", cor: "red" },
    { estilo: "delicado", cor: "#fff" },
    { estilo: "delicado", cor: "#ffd400;}" },
    { estilo: "<script>", cor: "#ffd400" },
    { cor: "#ffd400" },
  ])("recusa %o com 400 e não grava nada", async (campos) => {
    const s = await logadoComo("dono@a.test");
    const p = await postarLogado(s, "/painel/aparencia", campos);
    expect(p.statusCode).toBe(400);
    expect(p.body).toContain("Escolha uma cor da lista ou pelo seletor.");
    expect(p.body).not.toContain("script");
    expect(await lerTema(empA)).toEqual(TEMA_PADRAO);
  });

  it("POST sem _csrf não grava", async () => {
    const s = await logadoComo("dono@a.test");
    const p = await postarForm(s, "/painel/aparencia", { estilo: "delicado", cor: "#ffd400" });
    expect(p.statusCode).not.toBe(303);
    expect(await lerTema(empA)).toEqual(TEMA_PADRAO);
  });

  it("voltar ao padrão grava Firme sem cor", async () => {
    const s = await logadoComo("dono@a.test");
    await postarLogado(s, "/painel/aparencia", { estilo: "delicado", cor: "#ffd400" });
    const p = await postarLogado(s, "/painel/aparencia/padrao", {});
    expect(p.statusCode).toBe(303);
    expect(p.headers.location).toBe("/painel/aparencia?ok=padrao");
    expect(await lerTema(empA)).toEqual(TEMA_PADRAO);
  });

  it("a empresa B não recebe o tema publicado pela A", async () => {
    const s = await logadoComo("dono@a.test");
    await postarLogado(s, "/painel/aparencia", { estilo: "delicado", cor: "#ffd400" });
    const sb = await logadoComo("dono@b.test");
    const r = await obter(sb, "/painel");
    expect(r.body).toContain('data-estilo="firme"');
    expect(r.body).not.toContain("ffd400");
  });
});

describe("A1.17 quem não configura: funcionário recebe 403 em todas as rotas", () => {
  it.each([
    ["GET", "/painel/aparencia"],
    ["GET", "/painel/aparencia?estilo=delicado&cor=%23ffd400"],
    ["GET", "/painel/aparencia/cliente"],
  ])("%s %s", async (_metodo, url) => {
    const s = await logadoComo("func@a.test");
    expect((await obter(s, url)).statusCode).toBe(403);
  });

  it.each(["/painel/aparencia", "/painel/aparencia/padrao"])("POST %s", async (url) => {
    const s = await logadoComo("func@a.test");
    const p = await postarLogado(s, url, { estilo: "delicado", cor: "#ffd400" });
    expect(p.statusCode).toBe(403);
    expect(await lerTema(empA)).toEqual(TEMA_PADRAO);
  });
});

describe("A1.18 amostras: cada atalho tem a cor de CORES_SUGERIDAS", () => {
  const amostras = readFileSync(
    new URL("../src/web/estatico/amostras.css", import.meta.url),
    "utf8",
  );
  it.each(CORES_SUGERIDAS.map((c) => [c.nome, c.cor] as const))("%s", (nome, hex) => {
    const slug = nome
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase();
    expect(amostras).toContain(`.pn-cor-${slug}{background:${hex}}`);
  });
});

describe("A1.19 revisão: cor pronta, estilo marcado e campos da prévia", () => {
  it("a cor pronta vale com o estilo marcado (Firme publicado, Delicado marcado, Azul tocado)", async () => {
    const s = await logadoComo("dono@a.test");
    const r = await obter(s, "/painel/aparencia?estilo=delicado&cor=%2315434d&pronta=%231565c0");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('data-estilo="delicado"');
    expect(r.body).toContain('href="/tema/v1/1565c0.css"');
  });

  it("cor pronta fora do formato dá 400", async () => {
    const s = await logadoComo("dono@a.test");
    const r = await obter(s, "/painel/aparencia?estilo=delicado&pronta=red");
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain("Escolha uma cor da lista ou pelo seletor.");
  });

  it("cor repetida na URL dá 400, e não vira a cor padrão", async () => {
    const s = await logadoComo("dono@a.test");
    const r = await obter(s, "/painel/aparencia?estilo=delicado&cor=%23ff0000&cor=%2300ff00");
    expect(r.statusCode).toBe(400);
    expect(r.body).not.toContain("/tema/v1/8a6f5a.css");
  });

  it("a página de exemplo com só a cor (sem estilo) dá 400", async () => {
    const s = await logadoComo("dono@a.test");
    const r = await obter(s, "/painel/aparencia/cliente?cor=%23ffd400");
    expect(r.statusCode).toBe(400);
  });

  it("publicar a partir dos campos da própria prévia grava o que a prévia mostrou", async () => {
    const s = await logadoComo("dono@a.test");
    const previa = await obter(s, "/painel/aparencia?estilo=delicado&cor=%23e53935");
    const estilo = /name="estilo" value="(firme|delicado)"/.exec(previa.body)?.[1];
    const corDaPrevia = /name="cor" value="(#[0-9a-f]{6})"/.exec(previa.body)?.[1];
    expect(estilo).toBe("delicado");
    expect(corDaPrevia).toBe("#e53935");
    const p = await postarLogado(s, "/painel/aparencia", {
      estilo: estilo ?? "",
      cor: corDaPrevia ?? "",
    });
    expect(p.statusCode).toBe(303);
    expect(await lerTema(empA)).toEqual({ estilo: "delicado", cor: cor("#e53935") });
  });

  it("o link para a página de exemplo leva a cor da prévia", async () => {
    const s = await logadoComo("dono@a.test");
    const r = await obter(s, "/painel/aparencia?estilo=delicado&cor=%23e53935");
    expect(r.body).toContain("/painel/aparencia/cliente?estilo=delicado&amp;cor=%23e53935");
  });

  it("a tela mostra o estilo publicado marcado e a cor publicada no seletor", async () => {
    const s = await logadoComo("dono@a.test");
    await postarLogado(s, "/painel/aparencia", { estilo: "delicado", cor: "#ffd400" });
    const r = await obter(s, "/painel/aparencia");
    expect(r.body).toMatch(/value="delicado" checked/);
    expect(r.body).toContain('name="cor" value="#ffd400"');
    expect(r.body).toContain("Publicado agora: <strong>Delicado</strong>, cor escolhida.");
  });

  it("o nome da cor de atalho é o da lista", async () => {
    const s = await logadoComo("dono@a.test");
    await postarLogado(s, "/painel/aparencia", { estilo: "delicado", cor: "#1565c0" });
    const r = await obter(s, "/painel/aparencia");
    expect(r.body).toContain("Publicado agora: <strong>Delicado</strong>, azul.");
  });
});

describe("A1.20 revisão: nome do negócio no cabeçalho em todas as telas da empresa", () => {
  const TELAS = [
    "/painel",
    "/painel/aparencia",
    "/painel/financeiro",
    "/painel/agenda",
    "/painel/empresa",
    "/painel/secretaria",
    "/painel/link",
    "/painel/profissionais",
  ];
  const CABECALHO = '<span class="ax-cab-negocio">Salão da Ju</span>';

  it.each(TELAS)("o dono vê o nome em %s", async (url) => {
    const s = await logadoComo("dono@a.test");
    const r = await obter(s, url);
    expect(r.statusCode, url).toBe(200);
    expect(r.body, url).toContain(CABECALHO);
  });

  it("o administrador atuando na empresa vê o nome em todas essas telas", async () => {
    await contaComSenha(a.dono, { email: "adm@ax.test", papel: "admin_axiordos", nome: "Admin" });
    const s = await logadoComo("adm@ax.test");
    const atuar = await postarLogado(s, "/admin/atuar", { empresa_id: empA });
    expect(atuar.statusCode).toBe(303);
    for (const url of TELAS) {
      const r = await obter(s, url);
      expect(r.statusCode, url).toBe(200);
      expect(r.body, url).toContain(CABECALHO);
    }
  });
});

describe("A1.21 2ª revisão: o que a página envia e as bordas do pedido", () => {
  it("cada cor pronta é um botão que envia `pronta` com o valor da lista", async () => {
    const s = await logadoComo("dono@a.test");
    const r = await obter(s, "/painel/aparencia");
    for (const c of CORES_SUGERIDAS) {
      expect(r.body, c.nome).toContain(`<button type="submit" name="pronta" value="${c.cor}"`);
    }
  });

  it("só a cor pronta, sem estilo, dá 400; cor vazia vale como ausente", async () => {
    const s = await logadoComo("dono@a.test");
    expect((await obter(s, "/painel/aparencia?pronta=%231565c0")).statusCode).toBe(400);
    const vazia = await obter(s, "/painel/aparencia?estilo=delicado&cor=");
    expect(vazia.statusCode).toBe(200);
    expect(vazia.body).toContain('href="/tema/v1/8a6f5a.css"');
  });

  it("em /admin, o nome só aparece enquanto o administrador atua na empresa", async () => {
    await contaComSenha(a.dono, { email: "adm@ax.test", papel: "admin_axiordos", nome: "Admin" });
    const s = await logadoComo("adm@ax.test");
    expect((await obter(s, "/admin")).body).not.toContain("ax-cab-negocio");
    await postarLogado(s, "/admin/atuar", { empresa_id: empA });
    expect((await obter(s, "/admin")).body).toContain(
      '<span class="ax-cab-negocio">Salão da Ju</span>',
    );
  });
});
