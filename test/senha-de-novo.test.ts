import { describe, expect, it } from "vitest";
import type { Credencial, Plataforma, SessaoAtiva } from "../src/db/plataforma.ts";
import { parseContaId } from "../src/dominio/conta-id.ts";
import { hashSenha } from "../src/seguranca/senha-hash.ts";
import { sha256 } from "../src/seguranca/token.ts";
import { conferirSenhaDeNovo } from "../src/web/senha-de-novo.ts";
import type { SessaoAtual } from "../src/web/sessao.ts";

/**
 * Senha de novo (B2a, PR B, etapa 1), sem banco: a plataforma é falsa e anota as chamadas em ordem.
 * O hash é de verdade (Argon2id, `hashSenha`), para a conferência ser a do login.
 */

const CONTA = "0190a7d4-1111-7000-8000-000000000001";
const OUTRA_CONTA = "0190a7d4-2222-7000-8000-000000000002";
const SENHA = "Cavalo-Azul-Mesa-72";
const TOKEN_HASH = Buffer.alloc(32, 7);

const sessao: SessaoAtual = {
  contaId: parseContaId(CONTA),
  papel: "dono",
  nome: "Dono",
  email: "dono@a.test",
  empresaId: null,
  empresaAtuacaoId: null,
  expiraEm: new Date("2030-01-01T00:00:00Z"),
  tokenHash: TOKEN_HASH,
};

type Chamada = { readonly nome: string; readonly args: readonly unknown[] };

interface OpcoesFalsa {
  /** Id da reserva; `null` = bloqueado. Padrão: uma reserva qualquer. */
  readonly reserva?: string | null;
  readonly credencial?: Credencial | null;
  readonly registrarLanca?: Error;
  /** `false` = a sessão já não vale na releitura (encerrada durante a conferência). Padrão: vale. */
  readonly sessaoViva?: boolean;
  readonly sessaoLanca?: Error;
}

const SESSAO_VIVA: SessaoAtiva = {
  sessaoId: "0190a7d4-4444-7000-8000-000000000004",
  contaId: parseContaId(CONTA),
  email: "dono@a.test",
  nome: "Dono",
  papel: "dono",
  empresaId: null,
  empresaAtuacaoId: null,
  criadaEm: new Date("2030-01-01T00:00:00Z"),
  expiraEm: new Date("2030-01-01T00:00:00Z"),
};

function plataformaFalsa(o: OpcoesFalsa = {}) {
  const chamadas: Chamada[] = [];
  const plataforma: Pick<
    Plataforma,
    "reservarTentativaLogin" | "credencialParaLogin" | "registrarSenhaDeNovo" | "sessaoPorToken"
  > = {
    async reservarTentativaLogin(chave, ip) {
      chamadas.push({ nome: "reservar", args: [chave, ip] });
      return o.reserva === undefined ? "0190a7d4-3333-7000-8000-000000000003" : o.reserva;
    },
    async credencialParaLogin(email) {
      chamadas.push({ nome: "credencial", args: [email] });
      return o.credencial ?? null;
    },
    async registrarSenhaDeNovo(sessaoHash, tentativaId, ok) {
      chamadas.push({ nome: "registrar", args: [sessaoHash, tentativaId, ok] });
      if (o.registrarLanca !== undefined) {
        throw o.registrarLanca;
      }
    },
    async sessaoPorToken(tokenHash) {
      chamadas.push({ nome: "sessao", args: [tokenHash] });
      if (o.sessaoLanca !== undefined) {
        throw o.sessaoLanca;
      }
      return o.sessaoViva === false ? null : SESSAO_VIVA;
    },
  };
  return { plataforma, chamadas };
}

/** Credencial ativa da conta da sessão, com o hash da senha dada. */
async function credencialCom(senha: string, o: Partial<Credencial> = {}): Promise<Credencial> {
  return {
    contaId: CONTA,
    senhaHash: await hashSenha(senha),
    papel: "dono",
    empresaId: null,
    ativo: true,
    ...o,
  } as Credencial;
}

const nomes = (chamadas: readonly Chamada[]) => chamadas.map((c) => c.nome);

describe("conferirSenhaDeNovo", () => {
  it("senha certa: certa; ordem reservar, credencial, registrar(true) com o tokenHash e a reserva, sessao no fim", async () => {
    const f = plataformaFalsa({ credencial: await credencialCom(SENHA) });
    const r = await conferirSenhaDeNovo(f.plataforma, { sessao, ip: "203.0.113.7", senha: SENHA });
    expect(r).toBe("certa");
    expect(nomes(f.chamadas)).toEqual(["reservar", "credencial", "registrar", "sessao"]);
    const registro = f.chamadas[2]?.args;
    expect(registro?.[0]).toBe(TOKEN_HASH);
    expect(registro?.[1]).toBe("0190a7d4-3333-7000-8000-000000000003");
    expect(registro?.[2]).toBe(true);
    expect(f.chamadas[3]?.args[0]).toBe(TOKEN_HASH);
  });

  it("senha certa com a sessão encerrada na releitura: encerrada, e a sessão é relida com o tokenHash", async () => {
    const f = plataformaFalsa({ credencial: await credencialCom(SENHA), sessaoViva: false });
    const r = await conferirSenhaDeNovo(f.plataforma, { sessao, ip: "203.0.113.7", senha: SENHA });
    expect(r).toBe("encerrada");
    expect(nomes(f.chamadas)).toEqual(["reservar", "credencial", "registrar", "sessao"]);
    expect(f.chamadas[3]?.args[0]).toBe(TOKEN_HASH);
  });

  it("senha errada não consulta a sessão: errada, sem chamada de sessao", async () => {
    const f = plataformaFalsa({ credencial: await credencialCom(SENHA), sessaoViva: false });
    const r = await conferirSenhaDeNovo(f.plataforma, {
      sessao,
      ip: "203.0.113.7",
      senha: "Outra-Senha-Errada-1",
    });
    expect(r).toBe("errada");
    expect(nomes(f.chamadas)).not.toContain("sessao");
  });

  it("se a releitura da sessão lança, a função lança: nada é devolvido como certa", async () => {
    const f = plataformaFalsa({
      credencial: await credencialCom(SENHA),
      sessaoLanca: new Error("banco caiu na sessão"),
    });
    await expect(
      conferirSenhaDeNovo(f.plataforma, { sessao, ip: "203.0.113.7", senha: SENHA }),
    ).rejects.toThrow("banco caiu na sessão");
  });

  it("senha errada: errada e registrar(false)", async () => {
    const f = plataformaFalsa({ credencial: await credencialCom(SENHA) });
    const r = await conferirSenhaDeNovo(f.plataforma, {
      sessao,
      ip: "203.0.113.7",
      senha: "Outra-Senha-Errada-1",
    });
    expect(r).toBe("errada");
    expect(f.chamadas[2]?.args[2]).toBe(false);
  });

  it("reserva nula: bloqueada, sem consultar a credencial nem registrar", async () => {
    const f = plataformaFalsa({ reserva: null, credencial: await credencialCom(SENHA) });
    const r = await conferirSenhaDeNovo(f.plataforma, { sessao, ip: "203.0.113.7", senha: SENHA });
    expect(r).toBe("bloqueada");
    expect(nomes(f.chamadas)).toEqual(["reservar"]);
  });

  it("chave do limite: 32 bytes, igual a sha256 de 'senha-de-novo:' + conta, e diferente da do e-mail", async () => {
    const f = plataformaFalsa({ credencial: await credencialCom(SENHA) });
    await conferirSenhaDeNovo(f.plataforma, { sessao, ip: "203.0.113.7", senha: SENHA });
    const chave = f.chamadas[0]?.args[0] as Buffer;
    expect(chave).toHaveLength(32);
    expect(chave.equals(sha256(`senha-de-novo:${CONTA}`))).toBe(true);
    expect(chave.equals(sha256("dono@a.test"))).toBe(false);
  });

  it("credencial que não confere com a conta da sessão, com a mesma senha: errada", async () => {
    const casos: Array<[string, Credencial | null]> = [
      ["de outra conta", await credencialCom(SENHA, { contaId: OUTRA_CONTA })],
      ["inativa", await credencialCom(SENHA, { ativo: false })],
      ["sem hash (convite pendente)", await credencialCom(SENHA, { senhaHash: null })],
      ["inexistente", null],
    ];
    for (const [nome, credencial] of casos) {
      const f = plataformaFalsa({ credencial });
      const r = await conferirSenhaDeNovo(f.plataforma, {
        sessao,
        ip: "203.0.113.7",
        senha: SENHA,
      });
      expect(r, nome).toBe("errada");
      expect(f.chamadas[2]?.args[2], nome).toBe(false);
    }
  });

  it("senha vazia: errada, sem conferir o hash", async () => {
    const f = plataformaFalsa({ credencial: await credencialCom(SENHA) });
    const r = await conferirSenhaDeNovo(f.plataforma, { sessao, ip: "203.0.113.7", senha: "" });
    expect(r).toBe("errada");
    expect(f.chamadas[2]?.args[2]).toBe(false);
  });

  it("senha de 129 letras, cuja versão cortada em 128 seria a certa: errada", async () => {
    const certa = "a".repeat(128);
    const f = plataformaFalsa({ credencial: await credencialCom(certa) });
    const r = await conferirSenhaDeNovo(f.plataforma, {
      sessao,
      ip: "203.0.113.7",
      senha: `${certa}b`,
    });
    expect(r).toBe("errada");
  });

  it("IP ausente ou inválido: a reserva recebe null", async () => {
    for (const ip of [undefined, "não é um ip", "fe80::1%eth0"]) {
      const f = plataformaFalsa({ credencial: await credencialCom(SENHA) });
      await conferirSenhaDeNovo(f.plataforma, { sessao, ip, senha: SENHA });
      expect(f.chamadas[0]?.args[1], String(ip)).toBeNull();
    }
  });

  it("se o registro lança, a função lança: nada é confirmado", async () => {
    const f = plataformaFalsa({
      credencial: await credencialCom(SENHA),
      registrarLanca: new Error("banco caiu"),
    });
    await expect(
      conferirSenhaDeNovo(f.plataforma, { sessao, ip: "203.0.113.7", senha: SENHA }),
    ).rejects.toThrow("banco caiu");
  });
});
