import { createTransport } from "nodemailer";
import { describe, expect, it, vi } from "vitest";
import { EnviadorConsole } from "../src/email/console.ts";
import { EnviadorFalso } from "../src/email/falso.ts";
import { criarEnviador } from "../src/email/index.ts";
import {
  ASSUNTO_MUDANCA_DE_DINHEIRO,
  linkDoHistorico,
  linkRedefinicao,
  modeloConvite,
  modeloMudancaDeDinheiro,
  modeloRedefinicao,
} from "../src/email/modelos.ts";
import { criarTransporteSmtp, EnviadorSmtp } from "../src/email/smtp.ts";
import { gerarToken } from "../src/seguranca/token.ts";
import { configDeTeste } from "./ajudantes/web.ts";

// Espião no createTransport do nodemailer: conta como o EnviadorSmtp de produção monta o transporte (EM-8).
vi.mock("nodemailer", async (importarOriginal) => {
  const original = await importarOriginal<typeof import("nodemailer")>();
  return { ...original, createTransport: vi.fn(original.createTransport) };
});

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
  it("EM-6 o transporte leva a URL e os prazos de 20 s, 15 s e 90 s; criar não abre conexão", () => {
    // O transporte só guarda as opções (a conexão nasce no primeiro envio): nada é aberto aqui.
    const t = criarTransporteSmtp("smtp://u:p@127.0.0.1:9/");
    expect(t.options as unknown as Record<string, unknown>).toMatchObject({
      host: "127.0.0.1",
      port: 9,
      connectionTimeout: 20_000,
      greetingTimeout: 15_000,
      socketTimeout: 90_000,
    });
  });

  it("EM-8 o EnviadorSmtp de produção (sem transporte injetado) monta o transporte com os três prazos", () => {
    vi.mocked(createTransport).mockClear();
    new EnviadorSmtp("smtp://u:p@127.0.0.1:9/", "Axiordos <a@x.com>");
    expect(createTransport).toHaveBeenCalledTimes(1);
    expect(vi.mocked(createTransport).mock.calls[0]?.[0]).toMatchObject({
      url: "smtp://u:p@127.0.0.1:9/",
      connectionTimeout: 20_000,
      greetingTimeout: 15_000,
      socketTimeout: 90_000,
    });
  });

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

/** Fatia 2.1c-1 (PR B, EM): o aviso de mudança de dinheiro. Acréscimo: não altera os casos acima. */
describe("modeloMudancaDeDinheiro (PR B)", () => {
  const base = {
    para: "dona@a.test",
    nome: "Dona Ju",
    autorNome: "Dona Ju",
    quando: "05/01/2027 às 09:30",
    linhas: [{ rotulo: "Corte: preço", antes: "R$ 50,00", depois: "R$ 55,00" }],
    painelUrlBase: "https://painel.exemplo.com.br",
  };

  it("EM-1 escapa rótulo e nome no HTML, sem tag de fora", () => {
    const m = modeloMudancaDeDinheiro({
      ...base,
      nome: "Dona <i>Ju</i>",
      linhas: [{ rotulo: "<b>Corte</b>: preço", antes: "R$ 50,00", depois: "R$ 55,00" }],
    });
    expect(m.html).toContain("&lt;b&gt;Corte&lt;/b&gt;");
    expect(m.html).toContain("&lt;i&gt;Ju&lt;/i&gt;");
    expect(m.html).not.toContain("<b>");
    expect(m.html).not.toContain("<i>");
  });

  it("EM-2 quebra de linha em qualquer campo vira espaço, no texto e no HTML", () => {
    const quebra = "\r\nBcc: x@y.z";
    const m = modeloMudancaDeDinheiro({
      ...base,
      nome: `Dona${quebra}`,
      autorNome: `Ana${quebra}`,
      linhas: [
        { rotulo: `Corte${quebra}`, antes: `R$ 50,00${quebra}`, depois: `R$ 55,00${quebra}` },
      ],
    });
    expect(m.assunto).toBe(ASSUNTO_MUDANCA_DE_DINHEIRO);
    const linhas = m.texto.split("\n");
    expect(linhas.some((l) => l.startsWith("Bcc:"))).toBe(false);
    expect(m.texto).toContain("Corte Bcc: x@y.z: de R$ 50,00 Bcc: x@y.z para R$ 55,00 Bcc: x@y.z");
    expect(m.html).toContain("Dona Bcc: x@y.z");
    expect(m.html).not.toMatch(/[\r\u2028\u2029]/);
  });

  it("EM-7 U+2028 e U+2029 viram espaço, como \\r e \\n (no texto e no HTML)", () => {
    const m = modeloMudancaDeDinheiro({
      ...base,
      nome: "Dona\u2028Ju",
      autorNome: "Ana\u2029Silva",
      linhas: [{ rotulo: "Corte\u2029preço", antes: "R$ 50,00", depois: "R$ 55,00" }],
    });
    expect(m.texto).not.toMatch(/[\u2028\u2029]/);
    expect(m.html).not.toMatch(/[\u2028\u2029]/);
    expect(m.texto).toContain("Olá, Dona Ju.");
    expect(m.texto).toContain("Ana Silva mudou preço ou desconto");
    expect(m.texto).toContain("Corte preço: de R$ 50,00 para R$ 55,00");
  });

  it("EM-3 o único endereço é o link do histórico, a partir da base", () => {
    expect(linkDoHistorico(base.painelUrlBase)).toBe(
      "https://painel.exemplo.com.br/painel/secretaria/historico",
    );
    const m = modeloMudancaDeDinheiro(base);
    expect(m.texto.match(/https?:\/\/\S+/g)).toEqual([
      "https://painel.exemplo.com.br/painel/secretaria/historico",
    ]);
    expect(m.html?.match(/href="[^"]*"/g)).toEqual([
      'href="https://painel.exemplo.com.br/painel/secretaria/historico"',
    ]);
  });

  it("EM-4 nenhum endereço do aviso leva a 'desfazer', e o texto avisa para tocar em Desfazer", () => {
    const m = modeloMudancaDeDinheiro(base);
    expect(
      m.texto
        .match(/https?:\/\/\S+/g)
        ?.join(" ")
        .toLowerCase(),
    ).not.toContain("desfazer");
    expect(
      m.html
        ?.match(/href="[^"]*"/g)
        ?.join(" ")
        .toLowerCase(),
    ).not.toContain("desfazer");
    expect(m.texto).toContain("Não foi você? Entre no painel e toque em Desfazer.");
  });

  it("EM-5 as linhas saem todas, na ordem recebida; o destinatário é o recebido", () => {
    const m = modeloMudancaDeDinheiro({
      ...base,
      linhas: [
        { rotulo: "Corte: preço", antes: "R$ 50,00", depois: "R$ 55,00" },
        { rotulo: "Escova: preço", antes: "R$ 20,00", depois: "R$ 25,00" },
      ],
    });
    const indice1 = m.texto.indexOf("Corte: preço: de R$ 50,00 para R$ 55,00");
    const indice2 = m.texto.indexOf("Escova: preço: de R$ 20,00 para R$ 25,00");
    expect(indice1).toBeGreaterThan(-1);
    expect(indice2).toBeGreaterThan(indice1);
    expect(m.para).toBe(base.para);
  });
});
