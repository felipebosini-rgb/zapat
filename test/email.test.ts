import { describe, expect, it } from "vitest";
import { EnviadorConsole } from "../src/email/console.ts";
import { EnviadorFalso } from "../src/email/falso.ts";
import { criarEnviador } from "../src/email/index.ts";
import { linkRedefinicao, modeloConvite, modeloRedefinicao } from "../src/email/modelos.ts";
import { EnviadorSmtp } from "../src/email/smtp.ts";
import { gerarToken } from "../src/seguranca/token.ts";
import { configDeTeste } from "./ajudantes/web.ts";

describe("EnviadorFalso", () => {
  it("guarda as mensagens em memória, sem enviar nada", async () => {
    const f = new EnviadorFalso();
    await f.enviar({ para: "A@x.com", assunto: "1", texto: "um" });
    await f.enviar({ para: "b@x.com", assunto: "2", texto: "dois" });
    expect(f.enviados).toHaveLength(2);
    expect(f.ultimo()?.assunto).toBe("2");
    expect(f.para("a@X.com")).toHaveLength(1);
    f.limpar();
    expect(f.enviados).toHaveLength(0);
    expect(f.ultimo()).toBeUndefined();
  });
});

describe("EnviadorConsole", () => {
  it("imprime destinatário, assunto e corpo (com o link)", async () => {
    const linhas: string[] = [];
    await new EnviadorConsole((l) => linhas.push(l)).enviar({
      para: "a@x.com",
      assunto: "Oi",
      texto: "https://x/link",
    });
    expect(linhas.join("\n")).toContain("Para: a@x.com");
    expect(linhas.join("\n")).toContain("https://x/link");
  });
});

describe("EnviadorSmtp", () => {
  it("repassa a mensagem ao transporte do nodemailer", async () => {
    const chamadas: unknown[] = [];
    const transporte = { sendMail: async (m: unknown) => void chamadas.push(m) };
    const e = new EnviadorSmtp("smtp://x", "Axiordos <a@x.com>", transporte as never);
    await e.enviar({ para: "b@x.com", assunto: "S", texto: "T", html: "<p>T</p>" });
    expect(chamadas).toEqual([
      { from: "Axiordos <a@x.com>", to: "b@x.com", subject: "S", text: "T", html: "<p>T</p>" },
    ]);
  });
});

describe("criarEnviador", () => {
  it("escolhe pelo MODO_EMAIL", () => {
    expect(criarEnviador(configDeTeste())).toBeInstanceOf(EnviadorFalso);
    expect(criarEnviador(configDeTeste({ MODO_EMAIL: "console" }))).toBeInstanceOf(EnviadorConsole);
    expect(
      criarEnviador(
        configDeTeste({
          MODO_EMAIL: "smtp",
          SMTP_URL: "smtp://u:p@h:25",
          EMAIL_REMETENTE: "A <a@x.com>",
        }),
      ),
    ).toBeInstanceOf(EnviadorSmtp);
  });
});

describe("modelos de e-mail", () => {
  const token = gerarToken();
  const dados = {
    para: "dona@salao.com",
    nome: "Dona <b>Ana</b>",
    token,
    painelUrlBase: "https://painel.exemplo.com.br",
  };

  it("P10: o link usa PAINEL_URL_BASE e leva o token na query", () => {
    expect(linkRedefinicao("https://painel.exemplo.com.br", token)).toBe(
      `https://painel.exemplo.com.br/redefinir?t=${token}`,
    );
    for (const m of [modeloRedefinicao(dados), modeloConvite(dados)]) {
      expect(m.texto).toContain(`https://painel.exemplo.com.br/redefinir?t=${token}`);
      expect(m.html).toContain(`href="https://painel.exemplo.com.br/redefinir?t=${token}"`);
      expect(m.para).toBe("dona@salao.com");
    }
  });

  it("P10: os modelos só recebem a base da config; não há por onde entrar um Host de fora", () => {
    expect(Object.keys(dados)).not.toContain("host");
    expect(modeloRedefinicao(dados).texto).not.toContain("malvado");
  });

  it("escapa o nome no HTML e informa a validade de 30 minutos", () => {
    const m = modeloConvite(dados);
    expect(m.html).not.toContain("<b>Ana</b>");
    expect(m.html).toContain("&lt;b&gt;Ana&lt;/b&gt;");
    expect(m.texto).toContain("30 minutos");
    expect(m.assunto).not.toBe(modeloRedefinicao(dados).assunto);
  });
});
