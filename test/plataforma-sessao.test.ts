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
import { abrirSessaoDe, novoToken, sha256 } from "./ajudantes/plataforma.ts";

const MIN = 60_000;
const HORA = 60 * MIN;
const DIA = 24 * HORA;

describe("plataforma: abrir_sessao, sessao_por_token, encerrar_sessao", () => {
  let dono: pg.Client;
  let pool: pg.Pool;
  let plat: Plataforma;
  let empresa: Awaited<ReturnType<typeof criarEmpresa>>;
  let idDono: string;
  let idAdmin: string;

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
    idDono = await criarConta(dono, { email: "dono@s.test", nome: "Ju", empresaId: empresa });
    idAdmin = await criarConta(dono, { email: "admin@a.test", papel: "admin_axiordos" });
  });

  /** Move para o passado o uso e/ou a criação da sessão (como dono). */
  async function envelhecer(hash: Buffer, campo: "ultimo_uso_em" | "criada_em", ms: number) {
    await dono.query(
      `UPDATE plataforma.sessoes SET ${campo} = ${campo} - make_interval(secs => $2) WHERE token_hash = $1`,
      [hash, ms / 1000],
    );
  }

  it("abre sessão: dados da conta, limite total por papel e só o hash no banco", async () => {
    const { token, hash, sessao } = await abrirSessaoDe(plat, idDono);
    expect(sessao).toMatchObject({ contaId: idDono, papel: "dono", empresaId: empresa });
    expect(Math.abs(sessao.expiraEm.getTime() - (Date.now() + 14 * DIA))).toBeLessThan(MIN);

    const { rows } = await dono.query<{ token_hash: Buffer; ip: string; user_agent: string }>(
      "SELECT token_hash, host(ip) AS ip, user_agent FROM plataforma.sessoes",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.token_hash.equals(sha256(token))).toBe(true);
    expect(rows[0]?.token_hash.equals(hash)).toBe(true);
    expect(rows[0]).toMatchObject({ ip: "127.0.0.1", user_agent: "teste" });

    const adm = await abrirSessaoDe(plat, idAdmin);
    expect(adm.sessao).toMatchObject({ papel: "admin_axiordos", empresaId: null });
    expect(Math.abs(adm.sessao.expiraEm.getTime() - (Date.now() + 12 * HORA))).toBeLessThan(MIN);
  });

  it("user_agent é cortado em 256 caracteres; cada login usa token novo", async () => {
    const a = novoToken();
    const b = novoToken();
    await plat.abrirSessao({
      contaId: idDono,
      tokenHash: a.hash,
      ip: null,
      userAgent: "x".repeat(500),
      hashVerificado: HASH_EXEMPLO,
    });
    await plat.abrirSessao({
      contaId: idDono,
      tokenHash: b.hash,
      ip: null,
      userAgent: null,
      hashVerificado: HASH_EXEMPLO,
    });
    const { rows } = await dono.query<{ n: number }>(
      "SELECT max(length(user_agent)) AS n FROM plataforma.sessoes",
    );
    expect(rows[0]?.n).toBe(256);
    expect((await plat.sessaoPorToken(a.hash))?.sessaoId).not.toBe(
      (await plat.sessaoPorToken(b.hash))?.sessaoId,
    );
    // O mesmo token duas vezes não passa.
    await expect(
      plat.abrirSessao({
        contaId: idDono,
        tokenHash: a.hash,
        ip: null,
        userAgent: null,
        hashVerificado: HASH_EXEMPLO,
      }),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("sessao_por_token devolve a conta; token desconhecido: nada", async () => {
    const { hash } = await abrirSessaoDe(plat, idDono);
    expect(await plat.sessaoPorToken(hash)).toMatchObject({
      contaId: idDono,
      email: "dono@s.test",
      nome: "Ju",
      papel: "dono",
      empresaId: empresa,
      empresaAtuacaoId: null,
    });
    expect(await plat.sessaoPorToken(novoToken().hash)).toBeNull();
  });

  it("não abre sessão para conta inexistente, inativa ou sem senha (convite)", async () => {
    const inativa = await criarConta(dono, { email: "i@s.test", empresaId: empresa, ativo: false });
    const convite = await criarConta(dono, {
      email: "c@s.test",
      empresaId: empresa,
      senhaHash: null,
    });
    for (const contaId of [inativa, convite, "01950000-0000-7000-8000-000000000000"]) {
      expect(
        await plat.abrirSessao({
          contaId,
          tokenHash: novoToken().hash,
          ip: null,
          userAgent: null,
          hashVerificado: HASH_EXEMPLO,
        }),
      ).toBeNull();
    }
    const { rowCount } = await dono.query("SELECT 1 FROM plataforma.sessoes");
    expect(rowCount).toBe(0);
  });

  describe("expiração", () => {
    it("dono: ociosa há 3 dias e 1 h não volta; há 2 dias e 23 h volta", async () => {
      const { hash } = await abrirSessaoDe(plat, idDono);
      await envelhecer(hash, "ultimo_uso_em", 3 * DIA + HORA);
      expect(await plat.sessaoPorToken(hash)).toBeNull();

      const outra = await abrirSessaoDe(plat, idDono);
      await envelhecer(outra.hash, "ultimo_uso_em", 2 * DIA + 23 * HORA);
      expect(await plat.sessaoPorToken(outra.hash)).not.toBeNull();
    });

    it("dono: total de 14 dias, mesmo usada o tempo todo", async () => {
      const { hash } = await abrirSessaoDe(plat, idDono);
      // Criada há 14 dias e 1 h (expira_em acompanha), usada agora há pouco: só o total vale.
      await dono.query(
        `UPDATE plataforma.sessoes
            SET criada_em = criada_em - interval '14 days 1 hour',
                expira_em = expira_em - interval '14 days 1 hour'
          WHERE token_hash = $1`,
        [hash],
      );
      expect(await plat.sessaoPorToken(hash)).toBeNull();

      const viva = await abrirSessaoDe(plat, idDono);
      await dono.query(
        `UPDATE plataforma.sessoes
            SET criada_em = criada_em - interval '13 days 23 hours',
                expira_em = expira_em - interval '13 days 23 hours'
          WHERE token_hash = $1`,
        [viva.hash],
      );
      expect(await plat.sessaoPorToken(viva.hash)).not.toBeNull();
    });

    it("admin: ociosa há 2 h e 1 min não volta; há 1 h 59 min volta", async () => {
      const a = await abrirSessaoDe(plat, idAdmin);
      await envelhecer(a.hash, "ultimo_uso_em", 2 * HORA + MIN);
      expect(await plat.sessaoPorToken(a.hash)).toBeNull();

      const b = await abrirSessaoDe(plat, idAdmin);
      await envelhecer(b.hash, "ultimo_uso_em", 2 * HORA - MIN);
      expect(await plat.sessaoPorToken(b.hash)).not.toBeNull();
    });

    it("admin: total de 12 h", async () => {
      const a = await abrirSessaoDe(plat, idAdmin);
      await dono.query(
        `UPDATE plataforma.sessoes
            SET criada_em = criada_em - interval '12 hours 1 minute',
                expira_em = expira_em - interval '12 hours 1 minute'
          WHERE token_hash = $1`,
        [a.hash],
      );
      expect(await plat.sessaoPorToken(a.hash)).toBeNull();
    });

    it("sessão expirada não volta nem depois de novo uso (sem 'ressuscitar')", async () => {
      const { hash } = await abrirSessaoDe(plat, idDono);
      await envelhecer(hash, "ultimo_uso_em", 4 * DIA);
      expect(await plat.sessaoPorToken(hash)).toBeNull();
      expect(await plat.sessaoPorToken(hash)).toBeNull();
      const { rows } = await dono.query<{ velho: boolean }>(
        "SELECT ultimo_uso_em < now() - interval '3 days' AS velho FROM plataforma.sessoes",
      );
      expect(rows[0]?.velho).toBe(true);
    });
  });

  it("ultimo_uso_em só atualiza se passaram mais de 5 minutos", async () => {
    const { hash } = await abrirSessaoDe(plat, idDono);
    const ler = async (): Promise<number> => {
      const { rows } = await dono.query<{ s: string }>(
        "SELECT extract(epoch FROM now() - ultimo_uso_em) AS s FROM plataforma.sessoes WHERE token_hash = $1",
        [hash],
      );
      return Number(rows[0]?.s);
    };
    await envelhecer(hash, "ultimo_uso_em", 4 * MIN);
    await plat.sessaoPorToken(hash);
    expect(await ler()).toBeGreaterThan(3.9 * 60);
    await envelhecer(hash, "ultimo_uso_em", 2 * MIN); // 6 min
    await plat.sessaoPorToken(hash);
    expect(await ler()).toBeLessThan(30);
  });

  it("encerrar_sessao revoga; sessão revogada não volta; segunda vez devolve false", async () => {
    const { hash } = await abrirSessaoDe(plat, idDono);
    const outra = await abrirSessaoDe(plat, idDono);
    expect(await plat.encerrarSessao(hash)).toBe(true);
    expect(await plat.sessaoPorToken(hash)).toBeNull();
    expect(await plat.encerrarSessao(hash)).toBe(false);
    expect(await plat.encerrarSessao(novoToken().hash)).toBe(false);
    // A outra sessão da mesma conta segue válida.
    expect(await plat.sessaoPorToken(outra.hash)).not.toBeNull();
    const { rows } = await dono.query(
      "SELECT revogada_em FROM plataforma.sessoes WHERE token_hash = $1",
      [hash],
    );
    expect(rows[0]?.revogada_em).not.toBeNull();
  });

  it("revogada direto no banco também não volta; conta desativada derruba a sessão", async () => {
    const a = await abrirSessaoDe(plat, idDono);
    await dono.query("UPDATE plataforma.sessoes SET revogada_em = now() WHERE token_hash = $1", [
      a.hash,
    ]);
    expect(await plat.sessaoPorToken(a.hash)).toBeNull();

    const b = await abrirSessaoDe(plat, idDono);
    expect(await plat.sessaoPorToken(b.hash)).not.toBeNull();
    await dono.query("UPDATE plataforma.contas SET ativo = false WHERE id = $1", [idDono]);
    expect(await plat.sessaoPorToken(b.hash)).toBeNull();
  });

  it("rehash: novoHashSenha troca o hash junto com o login; hash inválido não abre sessão", async () => {
    const novo =
      "$argon2id$v=19$m=19456,t=2,p=1$bm92b3NhbHRub3Zvc2FsdA$bm92by1oYXNoLWRlLWV4ZW1wbG8tMDEyMzQ1Njc4OTA";
    const s = await plat.abrirSessao({
      contaId: idDono,
      tokenHash: novoToken().hash,
      ip: null,
      userAgent: null,
      hashVerificado: HASH_EXEMPLO,
      novoHashSenha: novo,
    });
    expect(s).not.toBeNull();
    expect((await plat.credencialParaLogin("dono@s.test"))?.senhaHash).toBe(novo);

    await expect(
      plat.abrirSessao({
        contaId: idDono,
        tokenHash: novoToken().hash,
        ip: null,
        userAgent: null,
        hashVerificado: novo,
        novoHashSenha: "texto puro",
      }),
    ).rejects.toBeInstanceOf(ErroDadosInvalidos);
    const { rowCount } = await dono.query("SELECT 1 FROM plataforma.sessoes");
    expect(rowCount).toBe(1);
    expect((await plat.credencialParaLogin("dono@s.test"))?.senhaHash).toBe(novo);
  });

  it("token em claro (43 caracteres) no lugar do hash é recusado pelo TS e pelo banco", async () => {
    const { token } = novoToken();
    await expect(
      plat.abrirSessao({
        contaId: idDono,
        tokenHash: Buffer.from(token),
        ip: null,
        userAgent: null,
        hashVerificado: HASH_EXEMPLO,
      }),
    ).rejects.toThrow(TypeError);
    await expect(
      pool.query("SELECT * FROM plataforma.abrir_sessao($1, $2, NULL, NULL, $3)", [
        idDono,
        Buffer.from(token),
        HASH_EXEMPLO,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("login e logout viram eventos de acesso sem segredo", async () => {
    const { hash } = await abrirSessaoDe(plat, idDono);
    await plat.encerrarSessao(hash);
    const { rows } = await dono.query<{ tipo: string; conta_id: string; detalhe: unknown }>(
      "SELECT tipo, conta_id, detalhe FROM plataforma.eventos_acesso ORDER BY id",
    );
    expect(rows.map((r) => r.tipo)).toEqual(["login", "logout"]);
    expect(rows.every((r) => r.conta_id === idDono)).toBe(true);
    expect(rows.every((r) => JSON.stringify(r.detalhe) === "{}")).toBe(true);
  });

  describe("D2: só abre sessão (e só faz rehash) se o hash gravado ainda é o que foi verificado", () => {
    const HASH_NOVO =
      "$argon2id$v=19$m=19456,t=2,p=1$bm92b3NhbHRub3Zvc2FsdA$bm92by1oYXNoLWRlLWV4ZW1wbG8tMDEyMzQ1Njc4OTA";
    const HASH_REHASH =
      "$argon2id$v=19$m=19456,t=2,p=1$cmVoYXNoc2FsdHJlaGFzaA$cmVoYXNoLWRlLWV4ZW1wbG8tMDEyMzQ1Njc4OTAxMjM";

    async function redefinir(email: string, novoHash: string): Promise<void> {
      const t = novoToken();
      await plat.pedirRedefinicao({ email, tokenHash: t.hash, ip: "10.3.3.3" });
      expect(await plat.redefinirSenha(t.hash, novoHash)).not.toBeNull();
    }
    const hashDaConta = async (): Promise<string | null> =>
      (await plat.credencialParaLogin("dono@s.test"))?.senhaHash ?? null;
    const sessoes = async (): Promise<number> =>
      Number(
        (await dono.query<{ n: string }>("SELECT count(*) AS n FROM plataforma.sessoes")).rows[0]
          ?.n,
      );

    it("verificar com o hash antigo, redefinir a senha e só então abrir: nada abre e o hash novo fica intacto", async () => {
      // 1) a aplicação lê a credencial e confere a senha contra este hash...
      const verificado = await hashDaConta();
      expect(verificado).toBe(HASH_EXEMPLO);
      // 2) ...a senha é redefinida (o link de redefinição foi usado) no meio do login...
      await redefinir("dono@s.test", HASH_NOVO);
      // 3) ...e só então a aplicação tenta abrir a sessão com o hash que conferiu.
      const aberta = await plat.abrirSessao({
        contaId: idDono,
        tokenHash: novoToken().hash,
        ip: "10.3.3.4",
        userAgent: null,
        hashVerificado: verificado ?? "",
      });
      expect(aberta).toBeNull();
      expect(await sessoes()).toBe(0);
      expect(await hashDaConta()).toBe(HASH_NOVO);
    });

    it("rehash com o hash antigo não sobrescreve a senha nova (e também não abre sessão)", async () => {
      await redefinir("dono@s.test", HASH_NOVO);
      const aberta = await plat.abrirSessao({
        contaId: idDono,
        tokenHash: novoToken().hash,
        ip: "10.3.3.5",
        userAgent: null,
        hashVerificado: HASH_EXEMPLO,
        novoHashSenha: HASH_REHASH,
      });
      expect(aberta).toBeNull();
      expect(await hashDaConta()).toBe(HASH_NOVO);
      expect(await sessoes()).toBe(0);
    });

    it("com o hash atual ainda abre (e o rehash grava)", async () => {
      await redefinir("dono@s.test", HASH_NOVO);
      const aberta = await plat.abrirSessao({
        contaId: idDono,
        tokenHash: novoToken().hash,
        ip: "10.3.3.6",
        userAgent: null,
        hashVerificado: HASH_NOVO,
        novoHashSenha: HASH_REHASH,
      });
      expect(aberta).not.toBeNull();
      expect(await hashDaConta()).toBe(HASH_REHASH);
    });

    it("hash verificado vazio ou de outra conta não abre", async () => {
      const outra = await criarConta(dono, {
        email: "outra@s.test",
        empresaId: empresa,
        senhaHash: HASH_NOVO,
      });
      for (const hashVerificado of ["", HASH_NOVO]) {
        expect(
          await plat.abrirSessao({
            contaId: idDono,
            tokenHash: novoToken().hash,
            ip: null,
            userAgent: null,
            hashVerificado,
          }),
          JSON.stringify(hashVerificado),
        ).toBeNull();
      }
      expect(await plat.sessaoPorToken(novoToken().hash)).toBeNull();
      expect(await sessoes()).toBe(0);
      // A outra conta abre com o hash dela.
      expect(
        await plat.abrirSessao({
          contaId: outra,
          tokenHash: novoToken().hash,
          ip: null,
          userAgent: null,
          hashVerificado: HASH_NOVO,
        }),
      ).not.toBeNull();
    });

    it("corrida abrir_sessao x redefinir_senha (20 rodadas): nunca sobra sessão válida e a senha nova vence", async () => {
      for (let i = 0; i < 20; i++) {
        const sessao = novoToken();
        const link = novoToken();
        await dono.query(
          "INSERT INTO plataforma.tokens_redefinicao (conta_id, token_hash, expira_em) VALUES ($1, $2, now() + interval '20 minutes')",
          [idDono, link.hash],
        );
        const atual = (await hashDaConta()) ?? "";
        const novo = i % 2 === 0 ? HASH_NOVO : HASH_REHASH;
        await Promise.all([
          plat.abrirSessao({
            contaId: idDono,
            tokenHash: sessao.hash,
            ip: "10.3.3.7",
            userAgent: null,
            hashVerificado: atual,
          }),
          plat.redefinirSenha(link.hash, novo),
        ]);
        expect(await hashDaConta(), `rodada ${i}`).toBe(novo);
        expect(await plat.sessaoPorToken(sessao.hash), `rodada ${i}`).toBeNull();
      }
    });
  });
});
