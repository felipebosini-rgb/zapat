import { hash, verify } from "@node-rs/argon2";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { lerConfigPainel } from "../src/config.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { hashSenha, precisaRehash } from "../src/seguranca/senha-hash.ts";
import { sha256 } from "../src/seguranca/token.ts";
import { aguardarTarefasPosteriores } from "../src/web/contexto.ts";
import {
  type Ambiente,
  abrirAmbiente,
  contaComSenha,
  csrfDeFormulario,
  entrar,
  entrarComSucesso,
  fecharAmbiente,
  limparBanco,
  novoNavegador,
  postarLogado,
  SENHA_BOA,
  semEmail,
  tokenDeSessao,
} from "./ajudantes/acesso.ts";
import { criarConta, criarEmpresa } from "./ajudantes/banco.ts";
import { novoToken } from "./ajudantes/plataforma.ts";
import { configDeTeste, extrairCsrf, obter, postarForm } from "./ajudantes/web.ts";

// Espião no verify do Argon2: conta quantas conferências de senha acontecem (L3).
vi.mock("@node-rs/argon2", async (importarOriginal) => {
  const original = await importarOriginal<typeof import("@node-rs/argon2")>();
  return { ...original, verify: vi.fn(original.verify) };
});

const MSG_INVALIDO = "E-mail ou senha incorretos.";
const MSG_BLOQUEIO = "Muitas tentativas. Tente de novo em alguns minutos.";

let a: Ambiente;
let empresa: EmpresaId;

beforeAll(async () => {
  a = await abrirAmbiente();
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparBanco(a);
  empresa = await criarEmpresa(a.dono, "Salão da Ju");
});

function novo() {
  return novoNavegador(a.s);
}

describe("L1: cookie de sessão", () => {
  it("tem __Host-, HttpOnly, Secure, SameSite=Lax, Path=/ e o banco guarda só o hash", async () => {
    await contaComSenha(a.dono, { email: "dona@salao.test", empresaId: empresa, papel: "dono" });
    const s = novo();
    const r = await entrarComSucesso(s, "dona@salao.test");
    expect(r.headers.location).toBe("/painel");

    const bruto = [r.headers["set-cookie"]].flat().map(String);
    const linha = bruto.find((c) => c.startsWith("__Host-zapat_sessao="));
    expect(linha).toBeDefined();
    expect(linha).toMatch(/;\s*HttpOnly/i);
    expect(linha).toMatch(/;\s*Secure/i);
    expect(linha).toMatch(/;\s*SameSite=Lax/i);
    expect(linha).toMatch(/;\s*Path=\//i);
    expect(linha).not.toMatch(/;\s*Domain=/i);
    expect(linha).toMatch(/;\s*Max-Age=\d+/i);

    const token = tokenDeSessao(s);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const { rows } = await a.dono.query<{ token_hash: Buffer }>(
      "SELECT token_hash FROM plataforma.sessoes",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.token_hash.equals(sha256(token))).toBe(true);
    // Nada do token em claro em nenhuma coluna da tabela.
    const { rows: texto } = await a.dono.query<{ t: string }>(
      "SELECT s::text AS t FROM plataforma.sessoes s",
    );
    expect(texto[0]?.t).not.toContain(token);
  });

  it("cada login gera um token novo", async () => {
    await contaComSenha(a.dono, { email: "dona@salao.test", empresaId: empresa, papel: "dono" });
    const s1 = novo();
    const s2 = novo();
    await entrarComSucesso(s1, "dona@salao.test");
    await entrarComSucesso(s2, "dona@salao.test");
    expect(tokenDeSessao(s1)).not.toBe(tokenDeSessao(s2));
  });

  it("entrar de novo no mesmo navegador revoga a sessão anterior", async () => {
    await contaComSenha(a.dono, { email: "dona@salao.test", empresaId: empresa, papel: "dono" });
    const s = novo();
    await entrarComSucesso(s, "dona@salao.test");
    const antigo = tokenDeSessao(s);
    // Quem já tem sessão e envia o formulário de entrada (aberto antes) leva um token novo.
    const r = await postarLogado(s, "/entrar", { email: "dona@salao.test", senha: SENHA_BOA });
    expect(r.statusCode).toBe(303);
    expect(tokenDeSessao(s)).not.toBe(antigo);
    const { rows } = await a.dono.query<{ n: string }>(
      "SELECT count(*) AS n FROM plataforma.sessoes WHERE revogada_em IS NULL",
    );
    expect(rows[0]?.n).toBe("1");
  });

  it("admin vai para /admin; dono e funcionário para /painel", async () => {
    await contaComSenha(a.dono, { email: "adm@ax.test", papel: "admin_axiordos" });
    await contaComSenha(a.dono, {
      email: "f@salao.test",
      papel: "funcionario",
      empresaId: empresa,
    });
    expect((await entrar(novo(), "adm@ax.test", SENHA_BOA)).headers.location).toBe("/admin");
    expect((await entrar(novo(), "f@salao.test", SENHA_BOA)).headers.location).toBe("/painel");
  });
});

describe("L2: respostas idênticas para todo motivo de falha", () => {
  it("senha errada, inexistente, inativa e convite pendente: mesmo status e mesmo corpo", async () => {
    await contaComSenha(a.dono, { email: "certa@salao.test", empresaId: empresa, papel: "dono" });
    await contaComSenha(a.dono, {
      email: "inativa@salao.test",
      empresaId: empresa,
      papel: "dono",
      ativo: false,
    });
    await criarConta(a.dono, {
      email: "pendente@salao.test",
      empresaId: empresa,
      papel: "funcionario",
      senhaHash: null,
    });

    const casos: Array<[string, string]> = [
      ["certa@salao.test", "senha-errada-123"],
      ["naoexiste@salao.test", SENHA_BOA],
      ["inativa@salao.test", SENHA_BOA],
      ["pendente@salao.test", SENHA_BOA],
    ];
    const respostas = [];
    for (const [email, senha] of casos) {
      const s = novo();
      const r = await entrar(s, email, senha);
      respostas.push({ status: r.statusCode, corpo: semEmail(r.body, email), r });
    }
    for (const x of respostas) {
      expect(x.status).toBe(401);
      expect(x.corpo).toContain(MSG_INVALIDO);
      // Sem cookie de sessão.
      expect(x.r.cookies.find((c) => c.name === "__Host-zapat_sessao")).toBeUndefined();
    }
    // Cada navegador tem o seu _csrf; fora isso o corpo é o mesmo.
    const normalizado = respostas.map((x) =>
      x.corpo.replace(/name="_csrf" value="[^"]+"/, 'name="_csrf" value="X"'),
    );
    for (const c of normalizado) {
      expect(c).toBe(normalizado[0]);
    }
  });

  it("campos em branco dão 400 e não contam como tentativa", async () => {
    const s = novo();
    const csrf = await csrfDeFormulario(s);
    const r = await postarForm(s, "/entrar", { email: "", senha: "", _csrf: csrf });
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain("Informe o e-mail e a senha.");
    const { rows } = await a.dono.query("SELECT 1 FROM plataforma.tentativas_login");
    expect(rows).toHaveLength(0);
  });
});

describe("L3: o Argon2 roda mesmo quando a conta não existe", () => {
  it("e-mail inexistente, conta inativa e convite pendente chamam verify uma vez; a certa também", async () => {
    await contaComSenha(a.dono, {
      email: "inativa@salao.test",
      empresaId: empresa,
      papel: "dono",
      ativo: false,
    });
    await criarConta(a.dono, {
      email: "pendente@salao.test",
      empresaId: empresa,
      papel: "funcionario",
      senhaHash: null,
    });
    await contaComSenha(a.dono, { email: "certa@salao.test", empresaId: empresa, papel: "dono" });
    const espiao = vi.mocked(verify);

    for (const email of ["naoexiste@salao.test", "inativa@salao.test", "pendente@salao.test"]) {
      const antes = espiao.mock.calls.length;
      const r = await entrar(novo(), email, SENHA_BOA);
      expect(r.statusCode).toBe(401);
      expect(espiao.mock.calls.length - antes, email).toBe(1);
    }
    const antes = espiao.mock.calls.length;
    expect((await entrar(novo(), "certa@salao.test", SENHA_BOA)).statusCode).toBe(303);
    expect(espiao.mock.calls.length - antes).toBe(1);
  });
});

describe("L4: bloqueio por e-mail", () => {
  it("10 falhas bloqueiam o e-mail, mesmo com a senha certa; inexistente bloqueia igual; depois da janela volta", async () => {
    await contaComSenha(a.dono, { email: "dona@salao.test", empresaId: empresa, papel: "dono" });

    for (const email of ["dona@salao.test", "fantasma@salao.test"]) {
      for (let i = 0; i < 10; i++) {
        const r = await entrar(novo(), email, `errada-${i}-xyz`);
        expect(r.statusCode, `${email} falha ${i + 1}`).toBe(401);
      }
    }

    const dona = await entrar(novo(), "dona@salao.test", SENHA_BOA);
    const fantasma = await entrar(novo(), "fantasma@salao.test", SENHA_BOA);
    expect(dona.statusCode).toBe(429);
    expect(fantasma.statusCode).toBe(429);
    expect(dona.body).toContain(MSG_BLOQUEIO);
    expect(semEmail(dona.body, "dona@salao.test").replace(/value="[^"]+"/g, "")).toBe(
      semEmail(fantasma.body, "fantasma@salao.test").replace(/value="[^"]+"/g, ""),
    );
    expect(dona.cookies.find((c) => c.name === "__Host-zapat_sessao")).toBeUndefined();
    // O bloqueio não abriu nenhuma sessão.
    const { rows } = await a.dono.query("SELECT 1 FROM plataforma.sessoes");
    expect(rows).toHaveLength(0);

    // Depois da janela de 15 minutos, volta ao normal.
    await a.dono.query(
      "UPDATE plataforma.tentativas_login SET momento = momento - interval '16 minutes'",
    );
    expect((await entrar(novo(), "dona@salao.test", SENHA_BOA)).statusCode).toBe(303);
  });

  it("L9: o e-mail é normalizado (maiúsculas, espaços e largura total contam como o mesmo)", async () => {
    await contaComSenha(a.dono, { email: "dona@salao.test", empresaId: empresa, papel: "dono" });
    expect((await entrar(novo(), "  Dona@SALAO.test  ", SENHA_BOA)).statusCode).toBe(303);
    expect((await entrar(novo(), "ｄｏｎａ@salao.test", SENHA_BOA)).statusCode).toBe(303);

    await entrar(novo(), "DONA@salao.test", "errada-1-xyz");
    await entrar(novo(), " dona@salao.test", "errada-2-xyz");
    await entrar(novo(), "ＤＯＮＡ@salao.test", "errada-3-xyz");
    const { rows } = await a.dono.query<{ n: string }>(
      "SELECT count(*) AS n FROM plataforma.tentativas_login WHERE chave = $1",
      [sha256("dona@salao.test")],
    );
    expect(rows[0]?.n).toBe("3");
  });
});

describe("L5: bloqueio por IP", () => {
  it("30 falhas do mesmo IP (e-mails diferentes) bloqueiam o IP; outro IP segue livre", async () => {
    await contaComSenha(a.dono, { email: "dona@salao.test", empresaId: empresa, papel: "dono" });
    const ruim = "203.0.113.7";
    for (let i = 0; i < 30; i++) {
      const r = await entrar(novo(), `fantasma${i}@salao.test`, "errada-xyz-1", {
        remoteAddress: ruim,
      });
      expect(r.statusCode, `falha ${i + 1}`).toBe(401);
    }
    const bloqueado = await entrar(novo(), "dona@salao.test", SENHA_BOA, { remoteAddress: ruim });
    expect(bloqueado.statusCode).toBe(429);
    expect(bloqueado.body).toContain(MSG_BLOQUEIO);
    const livre = await entrar(novo(), "dona@salao.test", SENHA_BOA, {
      remoteAddress: "203.0.113.8",
    });
    expect(livre.statusCode).toBe(303);
  });

  it("com TRUST_PROXY=1 o IP vem de X-Forwarded-For; sem ele, o cabeçalho é ignorado", async () => {
    const atras = await abrirAmbiente(
      lerConfigPainel({
        DATABASE_URL_APP: "postgres://zapat_app:x@localhost:5432/zapat_teste",
        AMBIENTE: "teste",
        PAINEL_URL_BASE: "https://painel.teste",
        MODO_EMAIL: "falso",
        TRUST_PROXY: "1",
      }),
    );
    try {
      await entrar(novo2(atras), "x@salao.test", "errada-xyz-1", {
        remoteAddress: "10.0.0.1",
        cabecalhos: { "x-forwarded-for": "198.51.100.9" },
      });
      await entrar(novo(), "y@salao.test", "errada-xyz-1", {
        cabecalhos: { "x-forwarded-for": "198.51.100.10" },
      });
      const { rows } = await a.dono.query<{ ip: string }>(
        "SELECT host(ip) AS ip FROM plataforma.tentativas_login ORDER BY momento",
      );
      expect(rows.map((r) => r.ip)).toEqual(["198.51.100.9", "127.0.0.1"]);
    } finally {
      await fecharAmbiente(atras);
    }
  });
});

function novo2(amb: Ambiente) {
  return novoNavegador(amb.s);
}

describe("L6: sessão expirada volta para /entrar", () => {
  async function comSessao(papel: "dono" | "admin_axiordos") {
    await contaComSenha(
      a.dono,
      papel === "dono"
        ? { email: "dona@salao.test", empresaId: empresa, papel: "dono" }
        : { email: "adm@ax.test", papel: "admin_axiordos" },
    );
    const s = novo();
    await entrarComSucesso(s, papel === "dono" ? "dona@salao.test" : "adm@ax.test");
    const rota = papel === "dono" ? "/painel" : "/admin";
    expect((await obter(s, rota)).statusCode).toBe(200);
    return { s, rota };
  }

  it("ociosa há mais que 3 dias (dono)", async () => {
    const { s, rota } = await comSessao("dono");
    await a.dono.query("UPDATE plataforma.sessoes SET ultimo_uso_em = now() - interval '4 days'");
    const r = await obter(s, rota);
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/entrar");
    // O cookie vencido é apagado do navegador.
    expect(s.cookies.obter(s.config.cookieSessao.nome)).toBeUndefined();
  });

  it("prazo total vencido (dono)", async () => {
    const { s, rota } = await comSessao("dono");
    await a.dono.query("UPDATE plataforma.sessoes SET expira_em = now() - interval '1 minute'");
    const r = await obter(s, rota);
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/entrar");
  });

  it("administrador: ociosa há mais que 2 horas", async () => {
    const { s, rota } = await comSessao("admin_axiordos");
    await a.dono.query("UPDATE plataforma.sessoes SET ultimo_uso_em = now() - interval '3 hours'");
    const r = await obter(s, rota);
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/entrar");
  });

  it("conta desativada derruba a sessão na hora", async () => {
    const { s, rota } = await comSessao("dono");
    await a.dono.query("UPDATE plataforma.contas SET ativo = false");
    expect((await obter(s, rota)).headers.location).toBe("/entrar");
  });
});

describe("L7: sair revoga a sessão", () => {
  it("POST /sair revoga no banco, apaga o cookie e o token antigo não volta a valer", async () => {
    await contaComSenha(a.dono, { email: "dona@salao.test", empresaId: empresa, papel: "dono" });
    const s = novo();
    await entrarComSucesso(s, "dona@salao.test");
    const token = tokenDeSessao(s);

    const pagina = await obter(s, "/painel");
    expect(pagina.statusCode).toBe(200);
    expect(pagina.body).toContain('action="/sair"');
    const r = await postarForm(s, "/sair", { _csrf: extrairCsrf(pagina.body) });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/entrar");
    const apagou = r.cookies.find((c) => c.name === "__Host-zapat_sessao");
    expect(apagou?.value).toBe("");
    expect(s.cookies.obter(s.config.cookieSessao.nome)).toBeUndefined();

    const { rows } = await a.dono.query<{ revogada: boolean }>(
      "SELECT revogada_em IS NOT NULL AS revogada FROM plataforma.sessoes",
    );
    expect(rows).toEqual([{ revogada: true }]);

    // Quem guardou o cookie antigo continua fora.
    const ladrao = novo();
    ladrao.cookies.definir(ladrao.config.cookieSessao.nome, token);
    const volta = await obter(ladrao, "/painel");
    expect(volta.statusCode).toBe(303);
    expect(volta.headers.location).toBe("/entrar");
  });

  it("POST /sair sem _csrf válido é recusado e a sessão continua", async () => {
    await contaComSenha(a.dono, { email: "dona@salao.test", empresaId: empresa, papel: "dono" });
    const s = novo();
    await entrarComSucesso(s, "dona@salao.test");
    const r = await postarForm(s, "/sair", { _csrf: "errado" });
    expect(r.statusCode).toBe(403);
    expect((await obter(s, "/painel")).statusCode).toBe(200);
  });
});

describe("L8: cookie falso, adulterado ou lixo não dá erro 500", () => {
  it("vai para /entrar", async () => {
    await contaComSenha(a.dono, { email: "dona@salao.test", empresaId: empresa, papel: "dono" });
    const real = novo();
    await entrarComSucesso(real, "dona@salao.test");
    const token = tokenDeSessao(real);
    const adulterado = `${token.slice(0, 20)}${token[20] === "A" ? "B" : "A"}${token.slice(21)}`;

    const valores = [
      "A".repeat(43),
      adulterado,
      token.slice(0, 42),
      `${token}x`,
      "nao é token",
      "%00%ff",
      "x".repeat(5000),
      "'; DROP TABLE plataforma.sessoes; --",
    ];
    for (const v of valores) {
      const s = novo();
      s.cookies.definir(s.config.cookieSessao.nome, v);
      for (const rota of ["/painel", "/admin"]) {
        const r = await obter(s, rota);
        expect(r.statusCode, `${rota} com cookie ${v.slice(0, 20)}`).toBe(303);
        expect(r.headers.location).toBe("/entrar");
      }
      // A tela de entrada abre normalmente.
      expect((await obter(s, "/entrar")).statusCode).toBe(200);
    }
    // A sessão verdadeira segue valendo.
    expect((await obter(real, "/painel")).statusCode).toBe(200);
  });
});

describe("L10: dono de A só vê A", () => {
  it("parâmetros que citam a empresa B são ignorados", async () => {
    const b = await criarEmpresa(a.dono, "Oficina do Beto");
    await contaComSenha(a.dono, {
      email: "dona@salao.test",
      empresaId: empresa,
      papel: "dono",
      nome: "Ju",
    });
    const s = novo();
    await entrarComSucesso(s, "dona@salao.test");

    for (const url of [
      "/painel",
      `/painel?empresa_id=${b}&empresa=${b}&e=${b}&id=${b}`,
      `/painel/${b}`,
    ]) {
      const r = await obter(s, url);
      if (url.startsWith("/painel/")) {
        expect(r.statusCode).toBe(404);
        continue;
      }
      expect(r.statusCode, url).toBe(200);
      expect(r.body, url).toContain("Salão da Ju");
      expect(r.body, url).not.toContain("Oficina do Beto");
      expect(r.body, url).not.toContain(b);
    }
    // Um POST que tenta trocar de empresa também não tem efeito (não existe rota para isso).
    const r = await postarLogado(s, "/painel", { empresa_id: b });
    expect([404, 405]).toContain(r.statusCode);
  });

  it("funcionário vê só a agenda em breve, da própria empresa", async () => {
    await contaComSenha(a.dono, {
      email: "f@salao.test",
      empresaId: empresa,
      papel: "funcionario",
      nome: "Cris",
    });
    const s = novo();
    await entrarComSucesso(s, "f@salao.test");
    const r = await obter(s, "/painel");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Sua agenda (em breve)");
  });
});

describe("A3: sem sessão vai para /entrar", () => {
  it.each(["/painel", "/admin"])("%s", async (rota) => {
    const r = await obter(novo(), rota);
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/entrar");
  });

  it("quem já está logado e abre /entrar vai direto para o seu painel", async () => {
    await contaComSenha(a.dono, { email: "dona@salao.test", empresaId: empresa, papel: "dono" });
    const s = novo();
    await entrarComSucesso(s, "dona@salao.test");
    const r = await obter(s, "/entrar");
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/painel");
  });
});

describe("R9.5: rehash no login", () => {
  it("hash com parâmetros antigos é trocado pelo atual na mesma entrada", async () => {
    const fraco = await hash(SENHA_BOA, { memoryCost: 8192, timeCost: 1, parallelism: 1 });
    expect(precisaRehash(fraco)).toBe(true);
    await criarConta(a.dono, {
      email: "dona@salao.test",
      empresaId: empresa,
      papel: "dono",
      senhaHash: fraco,
    });
    expect((await entrar(novo(), "dona@salao.test", SENHA_BOA)).statusCode).toBe(303);
    const { rows } = await a.dono.query<{ senha_hash: string }>(
      "SELECT senha_hash FROM plataforma.contas",
    );
    const novoHash = rows[0]?.senha_hash ?? "";
    expect(novoHash).not.toBe(fraco);
    expect(precisaRehash(novoHash)).toBe(false);
    // A mesma senha continua entrando com o hash novo.
    expect((await entrar(novo(), "dona@salao.test", SENHA_BOA)).statusCode).toBe(303);
  });
});

describe("D1: rajada de pedidos simultâneos não burla o limite de tentativas", () => {
  /** POSTs simultâneos de /entrar, cada um de um "navegador" com o seu _csrf. */
  async function rajada(
    tentativas: ReadonlyArray<{ email: string; senha: string }>,
    remoteAddress: string,
  ) {
    const navegadores = tentativas.map(() => novo());
    const csrfs = await Promise.all(navegadores.map((n) => csrfDeFormulario(n)));
    const espiao = vi.mocked(verify);
    const antes = espiao.mock.calls.length;
    const respostas = await Promise.all(
      navegadores.map((n, i) =>
        postarForm(
          n,
          "/entrar",
          {
            email: tentativas[i]?.email ?? "",
            senha: tentativas[i]?.senha ?? "",
            _csrf: csrfs[i] ?? "",
          },
          { remoteAddress },
        ),
      ),
    );
    return { respostas, conferencias: espiao.mock.calls.length - antes };
  }

  it("30 POSTs simultâneos com senha errada para o mesmo e-mail: no máximo 10 conferências, o resto 429", async () => {
    await contaComSenha(a.dono, { email: "dona@salao.test", empresaId: empresa, papel: "dono" });
    const { respostas, conferencias } = await rajada(
      Array.from({ length: 30 }, (_, i) => ({
        email: "dona@salao.test",
        senha: `errada-${i}-xyz`,
      })),
      "203.0.113.20",
    );
    expect(conferencias).toBeLessThanOrEqual(10);
    expect(respostas.filter((r) => r.statusCode === 401)).toHaveLength(10);
    expect(respostas.filter((r) => r.statusCode === 429)).toHaveLength(20);
    expect(respostas.filter((r) => ![401, 429].includes(r.statusCode))).toHaveLength(0);
    const { rows } = await a.dono.query<{ n: string }>(
      "SELECT count(*) AS n FROM plataforma.tentativas_login WHERE chave = $1",
      [sha256("dona@salao.test")],
    );
    expect(rows[0]?.n).toBe("10");
    // E o e-mail segue bloqueado, mesmo com a senha certa e de outro IP.
    const certa = await entrar(novo(), "dona@salao.test", SENHA_BOA, {
      remoteAddress: "203.0.113.21",
    });
    expect(certa.statusCode).toBe(429);
  });

  it("50 POSTs simultâneos do mesmo IP com e-mails diferentes: no máximo 30 conferências, o resto 429", async () => {
    const { respostas, conferencias } = await rajada(
      Array.from({ length: 50 }, (_, i) => ({
        email: `fantasma${i}@salao.test`,
        senha: `errada-${i}-xyz`,
      })),
      "203.0.113.30",
    );
    expect(conferencias).toBeLessThanOrEqual(30);
    expect(respostas.filter((r) => r.statusCode === 401)).toHaveLength(30);
    expect(respostas.filter((r) => r.statusCode === 429)).toHaveLength(20);
    const { rows } = await a.dono.query<{ n: string }>(
      "SELECT count(*) AS n FROM plataforma.tentativas_login WHERE host(ip) = '203.0.113.30'",
    );
    expect(rows[0]?.n).toBe("30");
  });

  it("login certo não conta como falha: 9 falhas + 5 entradas certas seguidas, e a conta não bloqueia", async () => {
    await contaComSenha(a.dono, { email: "dona@salao.test", empresaId: empresa, papel: "dono" });
    for (let i = 0; i < 9; i++) {
      expect((await entrar(novo(), "dona@salao.test", `errada-${i}-xyz`)).statusCode).toBe(401);
    }
    for (let i = 0; i < 5; i++) {
      expect((await entrar(novo(), "dona@salao.test", SENHA_BOA)).statusCode).toBe(303);
    }
    const { rows } = await a.dono.query<{ n: string }>(
      "SELECT count(*) AS n FROM plataforma.tentativas_login WHERE chave = $1",
      [sha256("dona@salao.test")],
    );
    expect(rows[0]?.n).toBe("9");
  });
});

describe("D2: corrida entre login e redefinição de senha", () => {
  const NOVA = "Lanterna-Verde-Rio-58";

  /** A próxima conferência de senha termina e, ANTES de o login seguir, a senha é redefinida. */
  async function redefinirNoMeioDoLogin(email: string): Promise<void> {
    const original = await vi.importActual<typeof import("@node-rs/argon2")>("@node-rs/argon2");
    vi.mocked(verify).mockImplementationOnce(async (hashed, password, opcoes) => {
      const confere = await original.verify(hashed, password, opcoes);
      const link = novoToken();
      expect(
        await a.plat.pedirRedefinicao({ email, tokenHash: link.hash, ip: "198.51.100.77" }),
      ).not.toBeNull();
      expect(await a.plat.redefinirSenha(link.hash, await hashSenha(NOVA))).not.toBeNull();
      return confere;
    });
  }

  async function hashDaConta(): Promise<string> {
    const { rows } = await a.dono.query<{ senha_hash: string }>(
      "SELECT senha_hash FROM plataforma.contas WHERE email = 'dona@salao.test'",
    );
    return rows[0]?.senha_hash ?? "";
  }

  it("a senha antiga estava certa, mas foi redefinida no meio: 401, sem cookie, sem sessão, hash novo intacto", async () => {
    await contaComSenha(a.dono, { email: "dona@salao.test", empresaId: empresa, papel: "dono" });
    await redefinirNoMeioDoLogin("dona@salao.test");
    const s = novo();
    const r = await entrar(s, "dona@salao.test", SENHA_BOA);
    expect(r.statusCode).toBe(401);
    expect(r.body).toContain(MSG_INVALIDO);
    expect(r.cookies.find((c) => c.name === "__Host-zapat_sessao")).toBeUndefined();
    const { rows } = await a.dono.query("SELECT 1 FROM plataforma.sessoes");
    expect(rows).toHaveLength(0);
    // O hash gravado é o da redefinição: a senha nova entra, a antiga não.
    const original = await vi.importActual<typeof import("@node-rs/argon2")>("@node-rs/argon2");
    const gravado = await hashDaConta();
    expect(await original.verify(gravado, NOVA)).toBe(true);
    expect(await original.verify(gravado, SENHA_BOA)).toBe(false);
    expect((await entrar(novo(), "dona@salao.test", NOVA)).statusCode).toBe(303);
  });

  it("com rehash pendente, o rehash da senha antiga não sobrescreve a redefinição", async () => {
    const fraco = await hash(SENHA_BOA, { memoryCost: 8192, timeCost: 1, parallelism: 1 });
    await criarConta(a.dono, {
      email: "dona@salao.test",
      empresaId: empresa,
      papel: "dono",
      senhaHash: fraco,
    });
    await redefinirNoMeioDoLogin("dona@salao.test");
    const r = await entrar(novo(), "dona@salao.test", SENHA_BOA);
    expect(r.statusCode).toBe(401);
    const original = await vi.importActual<typeof import("@node-rs/argon2")>("@node-rs/argon2");
    const gravado = await hashDaConta();
    expect(gravado).not.toBe(fraco);
    expect(await original.verify(gravado, NOVA)).toBe(true);
    expect(await original.verify(gravado, SENHA_BOA)).toBe(false);
    const { rows } = await a.dono.query("SELECT 1 FROM plataforma.sessoes");
    expect(rows).toHaveLength(0);
  });
});

describe("S1/S2: IP inválido (X-Forwarded-For forjado) falha fechado, sem erro 500", () => {
  const FORJADOS = [
    "lixo",
    "999.999.999.999",
    "1.2.3.4.5",
    "fe80::1%eth0",
    "::g",
    "<script>alert(1)</script>",
    "' OR 1=1 --",
    "1.2.3.4, lixo",
  ];

  async function atrasDeProxy(): Promise<Ambiente> {
    return abrirAmbiente(
      lerConfigPainel({
        DATABASE_URL_APP: "postgres://zapat_app:x@localhost:5432/zapat_teste",
        AMBIENTE: "teste",
        PAINEL_URL_BASE: "https://painel.teste",
        MODO_EMAIL: "falso",
        TRUST_PROXY: "1",
      }),
    );
  }

  it.each(FORJADOS)(
    "login com X-Forwarded-For %j: 429, nada reservado, nenhuma senha conferida",
    async (xff) => {
      const atras = await atrasDeProxy();
      try {
        await contaComSenha(a.dono, {
          email: "dona@salao.test",
          empresaId: empresa,
          papel: "dono",
        });
        const antes = vi.mocked(verify).mock.calls.length;
        const r = await entrar(novo2(atras), "dona@salao.test", SENHA_BOA, {
          remoteAddress: "10.0.0.1",
          cabecalhos: { "x-forwarded-for": xff },
        });
        expect(r.statusCode).toBe(429);
        expect(r.body).toContain(MSG_BLOQUEIO);
        expect(vi.mocked(verify).mock.calls.length).toBe(antes);
        expect((await a.dono.query("SELECT 1 FROM plataforma.tentativas_login")).rowCount).toBe(0);
        expect((await a.dono.query("SELECT 1 FROM plataforma.sessoes")).rowCount).toBe(0);
      } finally {
        await fecharAmbiente(atras);
      }
    },
  );

  it.each(FORJADOS)(
    "esqueci-senha com X-Forwarded-For %j: 200 igual ao normal, nenhum e-mail nem token",
    async (xff) => {
      const atras = await atrasDeProxy();
      try {
        await contaComSenha(a.dono, {
          email: "dona@salao.test",
          empresaId: empresa,
          papel: "dono",
        });
        const s = novo2(atras);
        const csrf = await csrfDeFormulario(s, "/esqueci-senha");
        const r = await postarForm(
          s,
          "/esqueci-senha",
          { email: "dona@salao.test", _csrf: csrf },
          { remoteAddress: "10.0.0.1", cabecalhos: { "x-forwarded-for": xff } },
        );
        await aguardarTarefasPosteriores(atras.s.app.painel);
        expect(r.statusCode).toBe(200);
        expect(r.body).toContain("Se o e-mail estiver cadastrado, você receberá um link.");
        expect(atras.s.enviador.enviados).toHaveLength(0);
        expect((await a.dono.query("SELECT 1 FROM plataforma.tokens_redefinicao")).rowCount).toBe(
          0,
        );
      } finally {
        await fecharAmbiente(atras);
      }
    },
  );
});

describe("configuração de teste", () => {
  it("o servidor de teste usa PAINEL_URL_BASE https (cookie Secure)", () => {
    expect(configDeTeste().cookieSessao).toEqual({ nome: "__Host-zapat_sessao", seguro: true });
  });
});
