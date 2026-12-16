import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarPlataforma, ErroDadosInvalidos, type Plataforma } from "../src/db/plataforma.ts";
import { criarPool } from "../src/db/pool.ts";
import {
  abrirDono,
  conferirPapelApp,
  criarConta,
  criarEmpresa,
  HASH_EXEMPLO,
  reiniciarDados,
  urlAppTeste,
} from "./ajudantes/banco.ts";
import { abrirSessaoDe, novoToken, varrerPlataforma } from "./ajudantes/plataforma.ts";

const NOVO_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$bm92b3NhbHRub3Zvc2FsdA$bm92by1oYXNoLWRlLWV4ZW1wbG8tMDEyMzQ1Njc4OTA";
const OUTRO_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$b3V0cm9zYWx0b3V0cm9zYQ$b3V0cm8taGFzaC1kZS1leGVtcGxvLTAxMjM0NTY3ODkw";

describe("plataforma: pedir_redefinicao e redefinir_senha", () => {
  let dono: pg.Client;
  let pool: pg.Pool;
  let plat: Plataforma;
  let empresa: Awaited<ReturnType<typeof criarEmpresa>>;
  let idConta: string;

  beforeAll(async () => {
    dono = await abrirDono();
    pool = criarPool(urlAppTeste(), 4);
    await conferirPapelApp(pool);
    plat = criarPlataforma(pool);
  });
  afterAll(async () => {
    await pool.end();
    await dono.end();
  });
  beforeEach(async () => {
    await reiniciarDados(dono);
    empresa = await criarEmpresa(dono, "Salão");
    idConta = await criarConta(dono, { email: "ju@s.test", nome: "Ju", empresaId: empresa });
  });

  const pedir = (email = "ju@s.test", ip: string | null = "10.1.1.1") => {
    const t = novoToken();
    return plat
      .pedirRedefinicao({ email, tokenHash: t.hash, ip })
      .then((r) => ({ ...t, resposta: r }));
  };

  /** Envelhece um token como dono; criado_em e expira_em juntos mantêm o CHECK de 30 min. */
  async function envelhecerToken(hash: Buffer, minutos: number): Promise<void> {
    await dono.query(
      `UPDATE plataforma.tokens_redefinicao
          SET criado_em = criado_em - make_interval(mins => $2),
              expira_em = expira_em - make_interval(mins => $2)
        WHERE token_hash = $1`,
      [hash, minutos],
    );
  }

  async function hashDaConta(): Promise<string | null> {
    return (await plat.credencialParaLogin("ju@s.test"))?.senhaHash ?? null;
  }

  describe("pedir_redefinicao", () => {
    it("conta existente: devolve e-mail e nome (e-mail normalizado); inexistente e inativa: nada", async () => {
      const t = await pedir("  JU@S.test ");
      expect(t.resposta).toEqual({ email: "ju@s.test", nome: "Ju" });
      expect((await pedir("nao@existe.test")).resposta).toBeNull();
      await criarConta(dono, { email: "off@s.test", empresaId: empresa, ativo: false });
      expect((await pedir("off@s.test")).resposta).toBeNull();
    });

    it("IP ausente falha fechado: nada é gerado nem devolvido (o convite do admin tem caminho próprio)", async () => {
      const t = novoToken();
      expect(
        await plat.pedirRedefinicao({ email: "ju@s.test", tokenHash: t.hash, ip: null }),
      ).toBeNull();
      expect(
        (
          await pool.query("SELECT * FROM plataforma.pedir_redefinicao($1, $2, NULL)", [
            "ju@s.test",
            t.hash,
          ])
        ).rowCount,
      ).toBe(0);
      expect((await dono.query("SELECT 1 FROM plataforma.tokens_redefinicao")).rowCount).toBe(0);
      expect((await dono.query("SELECT 1 FROM plataforma.eventos_acesso")).rowCount).toBe(0);
    });

    it("grava só o hash; validade de 30 minutos; o token em claro não aparece em nenhuma coluna", async () => {
      const t = await pedir();
      const { rows } = await dono.query<{ token_hash: Buffer; minutos: string; ip: string }>(
        `SELECT token_hash, extract(epoch FROM expira_em - criado_em) / 60 AS minutos, host(ip_pedido) AS ip
           FROM plataforma.tokens_redefinicao`,
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]?.token_hash.equals(t.hash)).toBe(true);
      expect(Number(rows[0]?.minutos)).toBe(30);
      expect(rows[0]?.ip).toBe("10.1.1.1");
      expect(await varrerPlataforma(dono, t.token)).toEqual([]);
      // O e-mail do convite também não vai para as tabelas de token, tentativas ou eventos.
      expect(await varrerPlataforma(dono, "ju@s.test")).toEqual(["contas.email"]);
    });

    it("token em claro no lugar do hash: recusado pelo TS e pelo banco (CHECK de 32 bytes)", async () => {
      const { token } = novoToken();
      await expect(
        plat.pedirRedefinicao({ email: "ju@s.test", tokenHash: Buffer.from(token), ip: null }),
      ).rejects.toThrow(TypeError);
      await expect(
        pool.query("SELECT * FROM plataforma.pedir_redefinicao($1, $2, '10.1.1.1')", [
          "ju@s.test",
          Buffer.from(token),
        ]),
      ).rejects.toMatchObject({ code: "23514" });
    });

    it("o CHECK recusa validade acima de 30 minutos (mesmo como dono)", async () => {
      await expect(
        dono.query(
          `INSERT INTO plataforma.tokens_redefinicao (conta_id, token_hash, expira_em)
           VALUES ($1, $2, now() + interval '31 minutes')`,
          [idConta, novoToken().hash],
        ),
      ).rejects.toMatchObject({ code: "23514", constraint: "tokens_redefinicao_validade" });
    });

    it("limite: 3 pedidos por conta por hora; o 4º não gera token nem invalida o anterior", async () => {
      const a = await pedir();
      await pedir();
      const c = await pedir();
      expect(a.resposta).not.toBeNull();
      expect(c.resposta).not.toBeNull();
      const d = await pedir();
      expect(d.resposta).toBeNull();
      expect((await dono.query("SELECT 1 FROM plataforma.tokens_redefinicao")).rowCount).toBe(3);
      // O 3º token (o último aceito) continua válido.
      expect(await plat.redefinirSenha(c.hash, NOVO_HASH)).toBe(idConta);
    });

    it("limite: depois de 1 hora volta a aceitar", async () => {
      for (let i = 0; i < 3; i++) {
        await pedir();
      }
      expect((await pedir()).resposta).toBeNull();
      await dono.query(
        "UPDATE plataforma.tokens_redefinicao SET criado_em = criado_em - interval '61 minutes', expira_em = expira_em - interval '61 minutes'",
      );
      expect((await pedir()).resposta).not.toBeNull();
    });

    it("limite por IP: 10 pedidos por hora do mesmo IP (contas diferentes); o 11º não gera token", async () => {
      for (let i = 0; i < 11; i++) {
        await criarConta(dono, { email: `u${i}@s.test`, empresaId: empresa });
      }
      for (let i = 0; i < 10; i++) {
        expect((await pedir(`u${i}@s.test`, "10.2.2.2")).resposta, `pedido ${i}`).not.toBeNull();
      }
      expect((await pedir("u10@s.test", "10.2.2.2")).resposta).toBeNull();
      // Outro IP, mesma conta nova: aceito.
      expect((await pedir("u10@s.test", "10.2.2.3")).resposta).not.toBeNull();
    });

    it("pedido novo invalida os anteriores", async () => {
      const a = await pedir();
      const b = await pedir();
      expect(await plat.redefinirSenha(a.hash, NOVO_HASH)).toBeNull();
      expect(await hashDaConta()).toBe(HASH_EXEMPLO);
      expect(await plat.redefinirSenha(b.hash, NOVO_HASH)).toBe(idConta);
      expect(await hashDaConta()).toBe(NOVO_HASH);
    });

    it("convite: conta sem senha define a senha pelo mesmo fluxo e então entra", async () => {
      const novo = await criarConta(dono, {
        email: "convidado@s.test",
        empresaId: empresa,
        senhaHash: null,
      });
      expect(
        await plat.abrirSessao({
          contaId: novo,
          tokenHash: novoToken().hash,
          ip: null,
          userAgent: null,
          hashVerificado: HASH_EXEMPLO,
        }),
      ).toBeNull();
      const t = await pedir("convidado@s.test");
      expect(t.resposta?.email).toBe("convidado@s.test");
      expect(await plat.redefinirSenha(t.hash, NOVO_HASH)).toBe(novo);
      expect(
        await plat.abrirSessao({
          contaId: novo,
          tokenHash: novoToken().hash,
          ip: null,
          userAgent: null,
          hashVerificado: NOVO_HASH,
        }),
      ).not.toBeNull();
    });
  });

  describe("redefinir_senha", () => {
    it("uso único: troca o hash, marca senha_alterada_em; reuso falha e não troca de novo", async () => {
      const t = await pedir();
      expect(await plat.redefinirSenha(t.hash, NOVO_HASH)).toBe(idConta);
      expect(await hashDaConta()).toBe(NOVO_HASH);
      const { rows } = await dono.query<{ senha_alterada_em: Date | null }>(
        "SELECT senha_alterada_em FROM plataforma.contas WHERE id = $1",
        [idConta],
      );
      expect(rows[0]?.senha_alterada_em).not.toBeNull();
      expect(await plat.redefinirSenha(t.hash, OUTRO_HASH)).toBeNull();
      expect(await hashDaConta()).toBe(NOVO_HASH);
    });

    it("token desconhecido: nada", async () => {
      expect(await plat.redefinirSenha(novoToken().hash, NOVO_HASH)).toBeNull();
      expect(await hashDaConta()).toBe(HASH_EXEMPLO);
    });

    it("29 minutos funciona; 31 minutos falha", async () => {
      const ok = await pedir();
      await envelhecerToken(ok.hash, 29);
      expect(await plat.redefinirSenha(ok.hash, NOVO_HASH)).toBe(idConta);

      const tarde = await pedir();
      await envelhecerToken(tarde.hash, 31);
      expect(await plat.redefinirSenha(tarde.hash, OUTRO_HASH)).toBeNull();
      expect(await hashDaConta()).toBe(NOVO_HASH);
    });

    it("revoga todas as sessões da conta (e só dela) e invalida outros tokens abertos", async () => {
      const outra = await criarConta(dono, { email: "outra@s.test", empresaId: empresa });
      const s1 = await abrirSessaoDe(plat, idConta);
      const s2 = await abrirSessaoDe(plat, idConta);
      const alheia = await abrirSessaoDe(plat, outra);
      const t = await pedir();
      // Segundo token aberto da mesma conta, inserido direto (o pedido novo invalidaria o primeiro).
      const extra = novoToken();
      await dono.query(
        "INSERT INTO plataforma.tokens_redefinicao (conta_id, token_hash, expira_em) VALUES ($1, $2, now() + interval '20 minutes')",
        [idConta, extra.hash],
      );

      expect(await plat.redefinirSenha(t.hash, NOVO_HASH)).toBe(idConta);
      expect(await plat.sessaoPorToken(s1.hash)).toBeNull();
      expect(await plat.sessaoPorToken(s2.hash)).toBeNull();
      expect(await plat.sessaoPorToken(alheia.hash)).not.toBeNull();
      expect(await plat.redefinirSenha(extra.hash, OUTRO_HASH)).toBeNull();
      expect(await hashDaConta()).toBe(NOVO_HASH);
    });

    it("hash fora do formato Argon2id: erro e o token NÃO é consumido", async () => {
      const t = await pedir();
      await expect(plat.redefinirSenha(t.hash, "senha em texto puro")).rejects.toBeInstanceOf(
        ErroDadosInvalidos,
      );
      expect(await hashDaConta()).toBe(HASH_EXEMPLO);
      expect(await plat.redefinirSenha(t.hash, NOVO_HASH)).toBe(idConta);
    });

    it("conta desativada depois do pedido: o token não vale", async () => {
      const t = await pedir();
      await dono.query("UPDATE plataforma.contas SET ativo = false WHERE id = $1", [idConta]);
      expect(await plat.redefinirSenha(t.hash, NOVO_HASH)).toBeNull();
      expect(await hashDaConta()).toBe(HASH_EXEMPLO);
    });

    it("dois consumos concorrentes do mesmo token: exatamente um sucesso (10 rodadas)", async () => {
      for (let i = 0; i < 10; i++) {
        const t = novoToken();
        await dono.query(
          "INSERT INTO plataforma.tokens_redefinicao (conta_id, token_hash, expira_em) VALUES ($1, $2, now() + interval '20 minutes')",
          [idConta, t.hash],
        );
        const [a, b] = await Promise.all([
          plat.redefinirSenha(t.hash, NOVO_HASH),
          plat.redefinirSenha(t.hash, OUTRO_HASH),
        ]);
        const sucessos = [a, b].filter((r) => r !== null);
        expect(sucessos, `rodada ${i}`).toEqual([idConta]);
        // O hash gravado é o do vencedor.
        const vencedor = a !== null ? NOVO_HASH : OUTRO_HASH;
        expect(await hashDaConta()).toBe(vencedor);
      }
    });

    it("eventos de acesso registram pedido e redefinição sem token nem hash", async () => {
      const t = await pedir();
      await plat.redefinirSenha(t.hash, NOVO_HASH);
      const { rows } = await dono.query<{ tipo: string; detalhe: unknown }>(
        "SELECT tipo, detalhe FROM plataforma.eventos_acesso ORDER BY id",
      );
      expect(rows.map((r) => r.tipo)).toEqual(["redefinicao_pedida", "senha_redefinida"]);
      expect(rows.every((r) => JSON.stringify(r.detalhe) === "{}")).toBe(true);
      expect(await varrerPlataforma(dono, t.token)).toEqual([]);
      expect(await varrerPlataforma(dono, t.hash.toString("hex"))).toEqual([]);
    });
  });
});
