import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarPlataforma, type Plataforma } from "../src/db/plataforma.ts";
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
import { sha256 } from "./ajudantes/plataforma.ts";

describe("plataforma: credencial_para_login e limites de força bruta", () => {
  let dono: pg.Client;
  let pool: pg.Pool;
  let plat: Plataforma;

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
  });

  describe("credencial_para_login", () => {
    it("devolve só conta_id, senha_hash, papel, empresa_id e ativo", async () => {
      const empresa = await criarEmpresa(dono, "Salão da Ju");
      const id = await criarConta(dono, { email: "ju@salao.test", empresaId: empresa });
      const { rows, fields } = await pool.query(
        "SELECT * FROM plataforma.credencial_para_login($1)",
        ["ju@salao.test"],
      );
      expect(fields.map((f) => f.name)).toEqual([
        "conta_id",
        "senha_hash",
        "papel",
        "empresa_id",
        "ativo",
      ]);
      expect(rows).toEqual([
        { conta_id: id, senha_hash: HASH_EXEMPLO, papel: "dono", empresa_id: empresa, ativo: true },
      ]);
    });

    it("normaliza o e-mail (minúsculas e espaços nas pontas; outros brancos são com a camada TS)", async () => {
      const empresa = await criarEmpresa(dono, "Salão");
      const id = await criarConta(dono, { email: "ju@salao.test", empresaId: empresa });
      for (const digitado of ["JU@Salao.TEST", "  ju@salao.test  "]) {
        const c = await plat.credencialParaLogin(digitado);
        expect(c?.contaId, JSON.stringify(digitado)).toBe(id);
      }
    });

    it("e-mail inexistente: nada; conta inativa e convite pendente: devolvidos com os marcadores", async () => {
      const empresa = await criarEmpresa(dono, "Salão");
      await criarConta(dono, { email: "inativa@s.test", empresaId: empresa, ativo: false });
      await criarConta(dono, { email: "convite@s.test", empresaId: empresa, senhaHash: null });
      const admin = await criarConta(dono, { email: "admin@s.test", papel: "admin_axiordos" });
      expect(await plat.credencialParaLogin("naoexiste@s.test")).toBeNull();
      expect((await plat.credencialParaLogin("inativa@s.test"))?.ativo).toBe(false);
      expect((await plat.credencialParaLogin("convite@s.test"))?.senhaHash).toBeNull();
      expect(await plat.credencialParaLogin("admin@s.test")).toEqual({
        contaId: admin,
        senhaHash: HASH_EXEMPLO,
        papel: "admin_axiordos",
        empresaId: null,
        ativo: true,
      });
    });
  });

  describe("reserva de tentativa e bloqueio por força bruta (10 por e-mail, 30 por IP, janela de 15 min)", () => {
    const chaveA = sha256("a@s.test");

    /** Reserva `vezes` tentativas (cada uma já conta como falha) e devolve os ids. */
    async function falhar(
      chave: Buffer,
      ip: string,
      vezes: number,
      contaId: string | null = null,
    ): Promise<string[]> {
      const ids: string[] = [];
      for (let i = 0; i < vezes; i++) {
        const id = await plat.reservarTentativaLogin(chave, ip);
        expect(id, `reserva ${i + 1}`).not.toBeNull();
        if (id) {
          await plat.registrarFalhaLogin(id, contaId);
          ids.push(id);
        }
      }
      return ids;
    }
    /** Está bloqueado? Reserva e, se coube, desfaz a reserva (como dono) para não alterar a contagem. */
    async function bloqueado(chave: Buffer, ip: string | null): Promise<boolean> {
      const id = await plat.reservarTentativaLogin(chave, ip);
      if (id === null) {
        return true;
      }
      await dono.query("DELETE FROM plataforma.tentativas_login WHERE id = $1", [id]);
      return false;
    }
    async function envelhecer(minutos: number): Promise<void> {
      await dono.query(
        "UPDATE plataforma.tentativas_login SET momento = momento - make_interval(mins => $1)",
        [minutos],
      );
    }

    it("9 falhas do e-mail não bloqueiam; a 10ª ainda é conferida e a 11ª é bloqueada (mesmo de outro IP)", async () => {
      await falhar(chaveA, "10.0.0.1", 9);
      expect(await bloqueado(chaveA, "10.0.0.1")).toBe(false);
      await falhar(chaveA, "10.0.0.1", 1);
      expect(await bloqueado(chaveA, "10.0.0.1")).toBe(true);
      expect(await bloqueado(chaveA, "10.9.9.9")).toBe(true);
      // Outro e-mail, outro IP: livre.
      expect(await bloqueado(sha256("b@s.test"), "10.9.9.9")).toBe(false);
    });

    it("e-mail inexistente acumula e bloqueia igual (a chave é só o hash)", async () => {
      const fantasma = sha256("fantasma@s.test");
      await falhar(fantasma, "10.0.0.2", 10);
      expect(await bloqueado(fantasma, "10.0.0.2")).toBe(true);
    });

    it("a falha com conta_id existente conta igual à sem conta", async () => {
      const empresa = await criarEmpresa(dono, "Salão");
      const id = await criarConta(dono, { email: "a@s.test", empresaId: empresa });
      await falhar(chaveA, "10.0.0.3", 5, id);
      await falhar(chaveA, "10.0.0.3", 5, null);
      expect(await bloqueado(chaveA, "10.0.0.3")).toBe(true);
    });

    it("depois da janela de 15 minutos volta (linhas envelhecidas como dono)", async () => {
      await falhar(chaveA, "10.0.0.4", 10);
      expect(await bloqueado(chaveA, "10.0.0.4")).toBe(true);
      await envelhecer(14);
      expect(await bloqueado(chaveA, "10.0.0.4")).toBe(true);
      await envelhecer(2); // 16 min no total
      expect(await bloqueado(chaveA, "10.0.0.4")).toBe(false);
    });

    it("29 falhas do IP (e-mails diferentes) não bloqueiam; a 30ª é conferida e a seguinte bloqueia o IP", async () => {
      for (let i = 0; i < 29; i++) {
        await falhar(sha256(`u${i}@s.test`), "10.0.0.5", 1);
      }
      expect(await bloqueado(sha256("novo@s.test"), "10.0.0.5")).toBe(false);
      await falhar(sha256("u29@s.test"), "10.0.0.5", 1);
      expect(await bloqueado(sha256("novo@s.test"), "10.0.0.5")).toBe(true);
      // Outro IP com e-mail novo não é bloqueado.
      expect(await bloqueado(sha256("novo@s.test"), "10.0.0.6")).toBe(false);
    });

    it("o IP volta depois da janela", async () => {
      for (let i = 0; i < 30; i++) {
        await falhar(sha256(`v${i}@s.test`), "10.0.0.7", 1);
      }
      expect(await bloqueado(sha256("x@s.test"), "10.0.0.7")).toBe(true);
      await envelhecer(16);
      expect(await bloqueado(sha256("x@s.test"), "10.0.0.7")).toBe(false);
    });

    it("a falha vira evento de acesso sem e-mail nem segredo", async () => {
      await falhar(chaveA, "10.0.0.8", 1);
      const { rows } = await dono.query(
        "SELECT tipo, conta_id, empresa_id, host(ip) AS ip, detalhe FROM plataforma.eventos_acesso",
      );
      expect(rows).toEqual([
        { tipo: "login_falhou", conta_id: null, empresa_id: null, ip: "10.0.0.8", detalhe: {} },
      ]);
    });

    it("chave que não é SHA-256 de 32 bytes é recusada (TS e banco)", async () => {
      await expect(
        plat.reservarTentativaLogin(Buffer.from("a@s.test"), "10.0.0.9"),
      ).rejects.toThrow(TypeError);
      await expect(
        pool.query("SELECT plataforma.reservar_tentativa_login($1, '10.0.0.9')", [
          Buffer.from("a@s.test"),
        ]),
      ).rejects.toMatchObject({ code: "23514" });
    });

    it("IP ausente falha fechado: nada é reservado, mesmo sem nenhuma tentativa anterior", async () => {
      expect(await plat.reservarTentativaLogin(chaveA, null)).toBeNull();
      expect((await dono.query("SELECT 1 FROM plataforma.tentativas_login")).rowCount).toBe(0);
    });

    it("a reserva já conta como falha; abrir_sessao com sucesso a apaga, com hash divergente a mantém", async () => {
      const empresa = await criarEmpresa(dono, "Salão");
      const conta = await criarConta(dono, { email: "a@s.test", empresaId: empresa });
      const contagem = async (): Promise<number> =>
        Number(
          (await dono.query<{ n: string }>("SELECT count(*) AS n FROM plataforma.tentativas_login"))
            .rows[0]?.n,
        );
      const r1 = await plat.reservarTentativaLogin(chaveA, "10.0.1.1");
      expect(await contagem()).toBe(1);
      // Hash divergente do gravado: não abre, e a reserva continua valendo como falha.
      expect(
        await plat.abrirSessao({
          contaId: conta,
          tokenHash: sha256("t1"),
          ip: "10.0.1.1",
          userAgent: null,
          hashVerificado: `${HASH_EXEMPLO}x`,
          tentativaId: r1,
        }),
      ).toBeNull();
      expect(await contagem()).toBe(1);
      // Sucesso: a reserva some.
      expect(
        await plat.abrirSessao({
          contaId: conta,
          tokenHash: sha256("t2"),
          ip: "10.0.1.1",
          userAgent: null,
          hashVerificado: HASH_EXEMPLO,
          tentativaId: r1,
        }),
      ).not.toBeNull();
      expect(await contagem()).toBe(0);
    });

    it("registrar_falha_login com reserva desconhecida não faz nada", async () => {
      await plat.registrarFalhaLogin("01950000-0000-7000-8000-000000000000", null);
      expect((await dono.query("SELECT 1 FROM plataforma.eventos_acesso")).rowCount).toBe(0);
    });

    it("rajada simultânea no mesmo e-mail: exatamente 10 reservas, as demais bloqueadas", async () => {
      const resultados = await Promise.all(
        Array.from({ length: 30 }, () => plat.reservarTentativaLogin(chaveA, "10.0.2.1")),
      );
      expect(resultados.filter((r) => r !== null)).toHaveLength(10);
      expect(resultados.filter((r) => r === null)).toHaveLength(20);
      const { rows } = await dono.query<{ n: string }>(
        "SELECT count(*) AS n FROM plataforma.tentativas_login WHERE chave = $1",
        [chaveA],
      );
      expect(rows[0]?.n).toBe("10");
    });

    it("rajada simultânea do mesmo IP com e-mails diferentes: exatamente 30 reservas", async () => {
      const resultados = await Promise.all(
        Array.from({ length: 50 }, (_, i) =>
          plat.reservarTentativaLogin(sha256(`r${i}@s.test`), "10.0.2.2"),
        ),
      );
      expect(resultados.filter((r) => r !== null)).toHaveLength(30);
      expect(resultados.filter((r) => r === null)).toHaveLength(20);
    });
  });
});
