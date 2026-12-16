import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import type { EnviadorEmail, MensagemEmail } from "../src/email/enviador.ts";
import { EnviadorFalso } from "../src/email/falso.ts";
import { sha256 } from "../src/seguranca/token.ts";
import { aguardarTarefasPosteriores } from "../src/web/contexto.ts";
import { criarServidor } from "../src/web/servidor.ts";
import {
  type Ambiente,
  abrirAmbiente,
  aguardarEnvios,
  contaComSenha,
  csrfDeFormulario,
  entrar,
  entrarComSucesso,
  fecharAmbiente,
  limparBanco,
  linkDoEmail,
  novoNavegador,
  SENHA_BOA,
} from "./ajudantes/acesso.ts";
import { criarEmpresa } from "./ajudantes/banco.ts";
import { varrerPlataforma } from "./ajudantes/plataforma.ts";
import { configDeTeste, obter, postarForm, type ServidorDeTeste } from "./ajudantes/web.ts";

const MSG_ESQUECI = "Se o e-mail estiver cadastrado, você receberá um link.";
const NOVA_SENHA = "Lanterna-Verde-Rio-58";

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
  await contaComSenha(a.dono, { email: "dona@salao.test", empresaId: empresa, papel: "dono" });
});

/** Pede o link como um navegador novo e devolve o resultado da resposta. */
async function pedirLink(email: string, s: ServidorDeTeste = novoNavegador(a.s), ip?: string) {
  const csrf = await csrfDeFormulario(s, "/esqueci-senha");
  const r = await postarForm(
    s,
    "/esqueci-senha",
    { email, _csrf: csrf },
    ip ? { remoteAddress: ip } : {},
  );
  await aguardarEnvios(a.s);
  return r;
}

/** Pede o link e devolve o token do e-mail enviado. */
async function tokenPedido(email = "dona@salao.test"): Promise<string> {
  const antes = a.s.enviador.para(email).length;
  await pedirLink(email);
  const msgs = a.s.enviador.para(email);
  expect(msgs.length).toBe(antes + 1);
  return linkDoEmail(msgs.at(-1)?.texto ?? "").token;
}

async function redefinir(
  token: string,
  senha: string,
  confirmacao = senha,
  s: ServidorDeTeste = novoNavegador(a.s),
) {
  const form = await obter(s, `/redefinir?t=${token}`);
  const csrf = /name="_csrf" value="([^"]+)"/.exec(form.body)?.[1] ?? "";
  return postarForm(s, "/redefinir", { t: token, senha, confirmacao, _csrf: csrf });
}

describe("P1: pedido de link", () => {
  it("e-mail cadastrado: 1 e-mail; inexistente: nenhum; a resposta é a mesma", async () => {
    const s = novoNavegador(a.s);
    const csrf = await csrfDeFormulario(s, "/esqueci-senha");
    const existente = await postarForm(s, "/esqueci-senha", {
      email: "dona@salao.test",
      _csrf: csrf,
    });
    await aguardarEnvios(a.s);
    expect(a.s.enviador.para("dona@salao.test")).toHaveLength(1);

    const inexistente = await postarForm(s, "/esqueci-senha", {
      email: "ninguem@salao.test",
      _csrf: csrf,
    });
    await aguardarEnvios(a.s);
    expect(a.s.enviador.para("ninguem@salao.test")).toHaveLength(0);
    expect(a.s.enviador.enviados).toHaveLength(1);

    expect(existente.statusCode).toBe(200);
    expect(inexistente.statusCode).toBe(existente.statusCode);
    expect(inexistente.body).toBe(existente.body);
    expect(existente.body).toContain(MSG_ESQUECI);
    expect(a.s.enviador.ultimo()?.assunto).toContain("Redefinição de senha");
  });

  it("e-mail mal escrito dá a mesma resposta e não envia nada", async () => {
    const r = await pedirLink("isto-nao-e-email");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain(MSG_ESQUECI);
    expect(a.s.enviador.enviados).toHaveLength(0);
  });

  it("e-mail em branco é erro de preenchimento (400), sem pedir nada", async () => {
    const r = await pedirLink("   ");
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain("Informe o e-mail.");
  });

  it("conta inativa e convite pendente: mesma resposta, nenhum e-mail para a inativa", async () => {
    await contaComSenha(a.dono, {
      email: "inativa@salao.test",
      empresaId: empresa,
      papel: "dono",
      ativo: false,
    });
    const r = await pedirLink("inativa@salao.test");
    expect(r.body).toContain(MSG_ESQUECI);
    expect(a.s.enviador.enviados).toHaveLength(0);
  });

  it("o e-mail só sai DEPOIS da resposta (o tempo não revela se a conta existe)", async () => {
    let liberar: () => void = () => {};
    const travado = new Promise<void>((r) => {
      liberar = r;
    });
    const chamadas: MensagemEmail[] = [];
    const enviador: EnviadorEmail = {
      async enviar(m) {
        chamadas.push(m);
        await travado;
      },
    };
    const config = configDeTeste();
    const app = await criarServidor({ config, enviador, plataforma: a.plat });
    await app.ready();
    try {
      const s: ServidorDeTeste = {
        app,
        config,
        enviador: new EnviadorFalso(),
        logs: a.s.logs,
        cookies: novoNavegador(a.s).cookies,
        fechar: async () => {},
      };
      const csrf = await csrfDeFormulario(s, "/esqueci-senha");
      // O envio fica preso até liberarmos; a resposta tem de sair mesmo assim.
      const r = await postarForm(s, "/esqueci-senha", { email: "dona@salao.test", _csrf: csrf });
      expect(r.statusCode).toBe(200);
      expect(r.body).toContain(MSG_ESQUECI);
      expect(app.painel.tarefasPosteriores.size).toBe(1);
      liberar();
      await aguardarTarefasPosteriores(app.painel);
      expect(chamadas).toHaveLength(1);
    } finally {
      liberar();
      await app.close();
    }
  });

  it("o próprio pedido de redefinição (pedirRedefinicao) também só roda DEPOIS da resposta", async () => {
    let liberar: () => void = () => {};
    const travado = new Promise<void>((r) => {
      liberar = r;
    });
    let pedidoIniciado = false;
    let pedidoConcluido = false;
    const plataforma = {
      ...a.plat,
      async pedirRedefinicao(e: Parameters<typeof a.plat.pedirRedefinicao>[0]) {
        pedidoIniciado = true;
        await travado;
        const r = await a.plat.pedirRedefinicao(e);
        pedidoConcluido = true;
        return r;
      },
    };
    const chamadas: MensagemEmail[] = [];
    const config = configDeTeste();
    const app = await criarServidor({
      config,
      enviador: {
        async enviar(m) {
          chamadas.push(m);
        },
      },
      plataforma,
    });
    await app.ready();
    try {
      const s: ServidorDeTeste = {
        app,
        config,
        enviador: new EnviadorFalso(),
        logs: a.s.logs,
        cookies: novoNavegador(a.s).cookies,
        fechar: async () => {},
      };
      const csrf = await csrfDeFormulario(s, "/esqueci-senha");
      // O pedido fica preso até liberarmos; a resposta tem de sair mesmo assim, com o corpo de sempre.
      const r = await postarForm(s, "/esqueci-senha", { email: "dona@salao.test", _csrf: csrf });
      expect(r.statusCode).toBe(200);
      expect(r.body).toContain(MSG_ESQUECI);
      expect(pedidoConcluido).toBe(false);
      expect(chamadas).toHaveLength(0);
      expect((await a.dono.query("SELECT 1 FROM plataforma.tokens_redefinicao")).rowCount).toBe(0);
      expect(app.painel.tarefasPosteriores.size).toBe(1);
      liberar();
      await aguardarTarefasPosteriores(app.painel);
      expect(pedidoIniciado).toBe(true);
      expect(pedidoConcluido).toBe(true);
      expect(chamadas).toHaveLength(1);
      expect((await a.dono.query("SELECT 1 FROM plataforma.tokens_redefinicao")).rowCount).toBe(1);
    } finally {
      liberar();
      await app.close();
    }
  });

  it("falha no envio não muda a resposta (e não vira erro 500)", async () => {
    const config = configDeTeste();
    const app = await criarServidor({
      config,
      enviador: {
        async enviar() {
          throw new Error("SMTP fora do ar");
        },
      },
      plataforma: a.plat,
    });
    await app.ready();
    try {
      const s: ServidorDeTeste = {
        app,
        config,
        enviador: new EnviadorFalso(),
        logs: a.s.logs,
        cookies: novoNavegador(a.s).cookies,
        fechar: async () => {},
      };
      const csrf = await csrfDeFormulario(s, "/esqueci-senha");
      const r = await postarForm(s, "/esqueci-senha", { email: "dona@salao.test", _csrf: csrf });
      expect(r.statusCode).toBe(200);
      expect(r.body).toContain(MSG_ESQUECI);
      await aguardarTarefasPosteriores(app.painel);
    } finally {
      await app.close();
    }
  });
});

describe("P2: o token do link não aparece no banco", () => {
  it("o banco guarda só o SHA-256", async () => {
    const token = await tokenPedido();
    expect(await varrerPlataforma(a.dono, token)).toEqual([]);
    const { rows } = await a.dono.query<{ token_hash: Buffer }>(
      "SELECT token_hash FROM plataforma.tokens_redefinicao",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.token_hash.equals(sha256(token))).toBe(true);
  });
});

describe("P3: o link só vale uma vez", () => {
  it("segundo uso falha com mensagem clara e link para pedir outro", async () => {
    const token = await tokenPedido();
    const ok = await redefinir(token, NOVA_SENHA);
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toContain("A sua senha foi salva");
    expect(ok.body).toContain('href="/entrar"');

    const repetido = await redefinir(token, "Outra-Senha-Boa-19");
    expect(repetido.statusCode).toBe(400);
    expect(repetido.body).toContain("já foi usado");
    expect(repetido.body).toContain('href="/esqueci-senha"');

    // A senha que vale é a do primeiro uso.
    expect((await entrar(novoNavegador(a.s), "dona@salao.test", NOVA_SENHA)).statusCode).toBe(303);
    expect(
      (await entrar(novoNavegador(a.s), "dona@salao.test", "Outra-Senha-Boa-19")).statusCode,
    ).toBe(401);
    expect((await entrar(novoNavegador(a.s), "dona@salao.test", SENHA_BOA)).statusCode).toBe(401);
  });

  it("token inventado ou malformado não funciona", async () => {
    const inventado = "A".repeat(43);
    const r1 = await redefinir(inventado, NOVA_SENHA);
    expect(r1.statusCode).toBe(400);
    expect(r1.body).toContain('href="/esqueci-senha"');
    const s = novoNavegador(a.s);
    const csrf = await csrfDeFormulario(s, "/esqueci-senha");
    const r2 = await postarForm(s, "/redefinir", {
      t: "curto",
      senha: NOVA_SENHA,
      confirmacao: NOVA_SENHA,
      _csrf: csrf,
    });
    expect(r2.statusCode).toBe(400);
    expect((await obter(s, "/redefinir?t=curto")).statusCode).toBe(400);
    expect((await obter(s, "/redefinir")).statusCode).toBe(400);
  });
});

describe("P4: 30 minutos de validade", () => {
  async function envelhecer(minutos: number): Promise<void> {
    await a.dono.query(
      `UPDATE plataforma.tokens_redefinicao
          SET criado_em = criado_em - make_interval(mins => $1),
              expira_em = expira_em - make_interval(mins => $1)`,
      [minutos],
    );
  }

  it("com 29 minutos funciona", async () => {
    const token = await tokenPedido();
    await envelhecer(29);
    expect((await redefinir(token, NOVA_SENHA)).statusCode).toBe(200);
  });

  it("com 31 minutos falha", async () => {
    const token = await tokenPedido();
    await envelhecer(31);
    const r = await redefinir(token, NOVA_SENHA);
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain("venceu");
    expect(r.body).toContain('href="/esqueci-senha"');
  });
});

describe("P5: pedido novo invalida o anterior", () => {
  it("só o último link vale", async () => {
    const primeiro = await tokenPedido();
    const segundo = await tokenPedido();
    expect(segundo).not.toBe(primeiro);
    expect((await redefinir(primeiro, NOVA_SENHA)).statusCode).toBe(400);
    expect((await redefinir(segundo, NOVA_SENHA)).statusCode).toBe(200);
  });
});

describe("P6: redefinir revoga todas as sessões", () => {
  it("os dois navegadores logados voltam para /entrar", async () => {
    const um = novoNavegador(a.s);
    const dois = novoNavegador(a.s);
    await entrarComSucesso(um, "dona@salao.test");
    await entrarComSucesso(dois, "dona@salao.test");
    expect((await obter(um, "/painel")).statusCode).toBe(200);
    expect((await obter(dois, "/painel")).statusCode).toBe(200);

    const token = await tokenPedido();
    expect((await redefinir(token, NOVA_SENHA)).statusCode).toBe(200);

    for (const s of [um, dois]) {
      const r = await obter(s, "/painel");
      expect(r.statusCode).toBe(303);
      expect(r.headers.location).toBe("/entrar");
    }
    const { rows } = await a.dono.query(
      "SELECT 1 FROM plataforma.sessoes WHERE revogada_em IS NULL",
    );
    expect(rows).toHaveLength(0);
  });
});

describe("P7: abrir o link não gasta o link", () => {
  it("GET /redefinir mostra o formulário, não consome e não muda o banco", async () => {
    const token = await tokenPedido();
    const antes = await a.dono.query("SELECT * FROM plataforma.tokens_redefinicao");
    const s = novoNavegador(a.s);
    for (let i = 0; i < 3; i++) {
      const r = await obter(s, `/redefinir?t=${token}`);
      expect(r.statusCode).toBe(200);
      expect(r.body).toContain('action="/redefinir"');
      expect(r.body).toContain('type="password"');
    }
    const depois = await a.dono.query("SELECT * FROM plataforma.tokens_redefinicao");
    expect(depois.rows).toEqual(antes.rows);
    expect(depois.rows[0]?.usado_em).toBeNull();
    expect((await redefinir(token, NOVA_SENHA)).statusCode).toBe(200);
  });
});

describe("P8: dois envios ao mesmo tempo, um só vence", () => {
  it("POST simultâneos com o mesmo link: um 200 e um 400", async () => {
    const token = await tokenPedido();
    const s1 = novoNavegador(a.s);
    const s2 = novoNavegador(a.s);
    const csrf1 = await csrfDeFormulario(s1, "/esqueci-senha");
    const csrf2 = await csrfDeFormulario(s2, "/esqueci-senha");
    const [r1, r2] = await Promise.all([
      postarForm(s1, "/redefinir", {
        t: token,
        senha: "Primeira-Senha-Boa-31",
        confirmacao: "Primeira-Senha-Boa-31",
        _csrf: csrf1,
      }),
      postarForm(s2, "/redefinir", {
        t: token,
        senha: "Segunda-Senha-Boa-42",
        confirmacao: "Segunda-Senha-Boa-42",
        _csrf: csrf2,
      }),
    ]);
    expect([r1.statusCode, r2.statusCode].sort()).toEqual([200, 400]);
    const { rows } = await a.dono.query<{ n: string }>(
      "SELECT count(*) AS n FROM plataforma.eventos_acesso WHERE tipo = 'senha_redefinida'",
    );
    expect(rows[0]?.n).toBe("1");
  });
});

describe("P9: limite de pedidos", () => {
  it("só os 3 primeiros pedidos da hora geram e-mail, e a resposta é sempre igual", async () => {
    const respostas: string[] = [];
    const s = novoNavegador(a.s);
    const csrf = await csrfDeFormulario(s, "/esqueci-senha");
    for (let i = 0; i < 5; i++) {
      const r = await postarForm(s, "/esqueci-senha", { email: "dona@salao.test", _csrf: csrf });
      await aguardarEnvios(a.s);
      respostas.push(`${r.statusCode}|${r.body}`);
    }
    expect(a.s.enviador.para("dona@salao.test")).toHaveLength(3);
    for (const r of respostas) {
      expect(r).toBe(respostas[0]);
    }
  });

  it("limite por IP: o 11º pedido da hora, de contas diferentes, não gera e-mail", async () => {
    for (let i = 0; i < 12; i++) {
      await contaComSenha(a.dono, {
        email: `pessoa${i}@salao.test`,
        empresaId: empresa,
        papel: "funcionario",
      });
    }
    for (let i = 0; i < 12; i++) {
      await pedirLink(`pessoa${i}@salao.test`, novoNavegador(a.s), "198.51.100.77");
    }
    expect(a.s.enviador.enviados).toHaveLength(10);
  });
});

describe("P10: Host malicioso não muda o link", () => {
  it("o link usa PAINEL_URL_BASE", async () => {
    const s = novoNavegador(a.s);
    const csrf = await csrfDeFormulario(s, "/esqueci-senha");
    await postarForm(
      s,
      "/esqueci-senha",
      { email: "dona@salao.test", _csrf: csrf },
      { cabecalhos: { host: "malvado.example", "x-forwarded-host": "malvado.example" } },
    );
    await aguardarEnvios(a.s);
    const { url } = linkDoEmail(a.s.enviador.ultimo()?.texto ?? "");
    expect(url.startsWith("https://painel.teste/redefinir?t=")).toBe(true);
    expect(a.s.enviador.ultimo()?.html ?? "").not.toContain("malvado");
  });
});

describe("R9.6: senha nova fraca é recusada e o link continua valendo", () => {
  it.each([
    ["curta", "Ab1!xyz", "pelo menos 8 caracteres"],
    ["comum", "12345678", "muito comum"],
    ["comum com maiúsculas", "Senha123", "muito comum"],
    ["longa demais", "x1".repeat(65), "no máximo 128"],
  ])("%s", async (_nome, senha, trecho) => {
    const token = await tokenPedido();
    const r = await redefinir(token, senha);
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain(trecho);
    expect(r.body).not.toContain(senha);
    // O link não foi gasto.
    expect((await redefinir(token, NOVA_SENHA)).statusCode).toBe(200);
  });

  it("confirmação diferente é recusada sem gastar o link", async () => {
    const token = await tokenPedido();
    const r = await redefinir(token, NOVA_SENHA, "Outra-Coisa-Boa-11");
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain("precisam ser iguais");
    expect((await redefinir(token, NOVA_SENHA)).statusCode).toBe(200);
  });

  it("senha nova de 8 caracteres e normalizada (NFKC) entra", async () => {
    const token = await tokenPedido();
    expect((await redefinir(token, "ｋｉｗｉ-ｏｋ-77")).statusCode).toBe(200);
    expect((await entrar(novoNavegador(a.s), "dona@salao.test", "kiwi-ok-77")).statusCode).toBe(
      303,
    );
  });
});
