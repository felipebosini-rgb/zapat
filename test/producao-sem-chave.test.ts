import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { ConfigInvalidaError, lerConfigPainel } from "../src/config.ts";
import { lerProvedorChaveMestra } from "../src/seguranca/chave-mestra.ts";
import { chaveMestraNova } from "./ajudantes/cofre.ts";

/**
 * K7. Produção sem chave mestra não sobe. A configuração de produção abaixo é COMPLETA (passa em
 * `lerConfigPainel`): só a chave mestra falta, então o que recusa é a chave.
 */

const SENHA_SMTP = "senha-smtp-secreta-123";
const SENHA_BANCO = "senha-do-banco-secreta-456";

const PRODUCAO_COMPLETA: Record<string, string> = {
  AMBIENTE: "producao",
  NODE_ENV: "production",
  PAINEL_URL_BASE: "https://painel.exemplo.com.br",
  MODO_EMAIL: "smtp",
  SMTP_URL: `smtps://usuario:${SENHA_SMTP}@smtp.exemplo.com.br:465`,
  EMAIL_REMETENTE: "Axiordos <nao-responda@exemplo.com.br>",
  TRUST_PROXY: "1",
  DATABASE_URL_APP: `postgres://zapat_app:${SENHA_BANCO}@127.0.0.1:1/zapat`,
  HOST: "127.0.0.1",
  PORTA: "0",
};

interface Saida {
  codigo: number | null;
  sinal: NodeJS.Signals | null;
  saida: string;
  erro: string;
  /** `true` se o processo ainda estava vivo depois da espera (e foi encerrado pelo teste). */
  vivo: boolean;
}

/** Roda `node src/main.ts` com ambiente limpo (nada do ambiente do teste, nem CHAVE_MESTRA). */
function subir(env: Record<string, string>, esperaMs = 0): Promise<Saida> {
  return new Promise((resolver, rejeitar) => {
    const filho = spawn(process.execPath, ["src/main.ts"], {
      cwd: new URL("../", import.meta.url),
      env: { PATH: process.env.PATH ?? "", ...env },
    });
    let saida = "";
    let erro = "";
    let vivo = false;
    filho.stdout.on("data", (d) => {
      saida += String(d);
    });
    filho.stderr.on("data", (d) => {
      erro += String(d);
    });
    filho.on("error", rejeitar);
    filho.on("close", (codigo, sinal) => resolver({ codigo, sinal, saida, erro, vivo }));
    if (esperaMs > 0) {
      setTimeout(() => {
        if (filho.exitCode === null && filho.signalCode === null) {
          vivo = true;
          filho.kill("SIGTERM");
        }
      }, esperaMs);
    }
  });
}

function semSegredos(texto: string): void {
  for (const segredo of [SENHA_SMTP, SENHA_BANCO]) {
    expect(texto).not.toContain(segredo);
  }
}

describe("K7. produção sem chave mestra", () => {
  it("a configuração de produção usada aqui é completa: lerConfigPainel aceita", () => {
    expect(() => lerConfigPainel(PRODUCAO_COMPLETA)).not.toThrow();
  });

  it("lerProvedorChaveMestra lança sem CHAVE_MESTRA, citando só o nome da variável", () => {
    for (const env of [{}, { CHAVE_MESTRA: "" }, { CHAVE_MESTRA_ANTERIOR: chaveMestraNova() }]) {
      expect(() => lerProvedorChaveMestra(env)).toThrow(ConfigInvalidaError);
      expect(() => lerProvedorChaveMestra(env)).toThrow(/CHAVE_MESTRA/);
    }
    expect(() => lerProvedorChaveMestra({ CHAVE_MESTRA: chaveMestraNova() })).not.toThrow();
  });

  it("node src/main.ts com produção completa e sem chave sai com código ≠ 0 e cita CHAVE_MESTRA", async () => {
    const r = await subir(PRODUCAO_COMPLETA);
    expect(r.vivo).toBe(false);
    expect(r.codigo).not.toBe(0);
    expect(r.codigo).not.toBeNull();
    expect(r.erro).toContain("CHAVE_MESTRA");
    semSegredos(r.erro + r.saida);
  });

  it("chave inválida: também não sobe, e o valor não aparece na saída", async () => {
    for (const lixo of ["lixo-que-nao-e-base64-chave-secreta", "AAAA"]) {
      const r = await subir({ ...PRODUCAO_COMPLETA, CHAVE_MESTRA: lixo });
      expect(r.codigo, lixo).not.toBe(0);
      expect(r.erro).toContain("CHAVE_MESTRA");
      expect(r.erro + r.saida).not.toContain(lixo);
      semSegredos(r.erro + r.saida);
    }
  });

  it("só a chave anterior não basta", async () => {
    const anterior = chaveMestraNova();
    const r = await subir({ ...PRODUCAO_COMPLETA, CHAVE_MESTRA_ANTERIOR: anterior });
    expect(r.codigo).not.toBe(0);
    expect(r.erro).toContain("CHAVE_MESTRA");
    expect(r.erro + r.saida).not.toContain(anterior);
  });

  it("controle: com a chave, o mesmo ambiente sobe (fica vivo) e encerra limpo no SIGTERM", async () => {
    const chave = chaveMestraNova();
    const r = await subir({ ...PRODUCAO_COMPLETA, CHAVE_MESTRA: chave }, 2500);
    expect(r.vivo, `saiu antes da hora: ${r.erro.slice(0, 300)}`).toBe(true);
    expect(r.codigo).toBe(0);
    expect(r.erro + r.saida).not.toContain(chave);
  });
});
