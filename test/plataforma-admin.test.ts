import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  criarPlataforma,
  ErroDadosInvalidos,
  ErroEmailJaCadastrado,
  ErroEmpresaInexistente,
  ErroSemPermissao,
  type Plataforma,
} from "../src/db/plataforma.ts";
import { criarPool } from "../src/db/pool.ts";
import { parseEmpresaId } from "../src/dominio/empresa-id.ts";
import {
  abrirDono,
  comoDono,
  conferirPapelApp,
  criarConta,
  criarEmpresa,
  reiniciarDados,
  urlAppTeste,
} from "./ajudantes/banco.ts";
import { abrirSessaoDe, novoToken } from "./ajudantes/plataforma.ts";

describe("plataforma: criar_empresa, criar_conta, listar_empresas, atuar_em_empresa", () => {
  let dono: pg.Client;
  let pool: pg.Pool;
  let plat: Plataforma;
  let admin: Buffer;
  let idAdmin: string;
  let sDono: Buffer;
  let sFunc: Buffer;
  let empresa: Awaited<ReturnType<typeof criarEmpresa>>;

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
    empresa = await criarEmpresa(dono, "Empresa Base");
    idAdmin = await criarConta(dono, { email: "admin@a.test", papel: "admin_axiordos" });
    const idDono = await criarConta(dono, { email: "dono@s.test", empresaId: empresa });
    const idFunc = await criarConta(dono, {
      email: "func@s.test",
      empresaId: empresa,
      papel: "funcionario",
    });
    admin = (await abrirSessaoDe(plat, idAdmin)).hash;
    sDono = (await abrirSessaoDe(plat, idDono)).hash;
    sFunc = (await abrirSessaoDe(plat, idFunc)).hash;
  });

  const eventos = async (tipo: string) =>
    (await dono.query("SELECT * FROM plataforma.eventos_acesso WHERE tipo = $1", [tipo])).rows;

  describe("criar_empresa", () => {
    it("admin cria: empresa em public.empresas (nome, fuso), espelho em plataforma.empresas e evento", async () => {
      const id = await plat.criarEmpresa(admin, {
        nomeCadastro: "  Ju Beleza LTDA ",
        nome: "Salão da Ju",
        fuso: "America/Manaus",
      });
      parseEmpresaId(id);
      const publica = await comoDono(dono, id, (c) =>
        c.query<{ nome: string; fuso_horario: string; ativo: boolean }>(
          "SELECT nome, fuso_horario, ativo FROM public.empresas WHERE id = $1",
          [id],
        ),
      );
      expect(publica.rows).toEqual([
        { nome: "Salão da Ju", fuso_horario: "America/Manaus", ativo: true },
      ]);
      const espelho = await dono.query(
        "SELECT nome_cadastro, criada_por FROM plataforma.empresas WHERE id = $1",
        [id],
      );
      expect(espelho.rows).toEqual([{ nome_cadastro: "Ju Beleza LTDA", criada_por: idAdmin }]);
      const ev = await eventos("empresa_criada");
      expect(ev).toHaveLength(1);
      expect(ev[0]).toMatchObject({ conta_id: idAdmin, empresa_id: id });
    });

    it("fuso padrão America/Sao_Paulo", async () => {
      const id = await plat.criarEmpresa(admin, { nomeCadastro: "X", nome: "Y" });
      const r = await comoDono(dono, id, (c) =>
        c.query<{ fuso_horario: string }>("SELECT fuso_horario FROM public.empresas"),
      );
      expect(r.rows[0]?.fuso_horario).toBe("America/Sao_Paulo");
    });

    it("dono, funcionário, sessão inexistente, revogada ou expirada: ErroSemPermissao e nada é criado", async () => {
      const antes = (await dono.query("SELECT 1 FROM plataforma.empresas")).rowCount;
      const entrada = { nomeCadastro: "X", nome: "Y" };
      await expect(plat.criarEmpresa(sDono, entrada)).rejects.toBeInstanceOf(ErroSemPermissao);
      await expect(plat.criarEmpresa(sFunc, entrada)).rejects.toBeInstanceOf(ErroSemPermissao);
      await expect(plat.criarEmpresa(novoToken().hash, entrada)).rejects.toBeInstanceOf(
        ErroSemPermissao,
      );
      await plat.encerrarSessao(admin);
      await expect(plat.criarEmpresa(admin, entrada)).rejects.toBeInstanceOf(ErroSemPermissao);

      const outro = (await abrirSessaoDe(plat, idAdmin)).hash;
      await dono.query(
        "UPDATE plataforma.sessoes SET ultimo_uso_em = now() - interval '3 hours' WHERE token_hash = $1",
        [outro],
      );
      await expect(plat.criarEmpresa(outro, entrada)).rejects.toBeInstanceOf(ErroSemPermissao);
      expect((await dono.query("SELECT 1 FROM plataforma.empresas")).rowCount).toBe(antes);
      expect((await dono.query("SELECT 1 FROM public.empresas")).rowCount).toBe(0);
    });

    it("entrada inválida: nome vazio ou fuso desconhecido", async () => {
      await expect(
        plat.criarEmpresa(admin, { nomeCadastro: " ", nome: "Y" }),
      ).rejects.toBeInstanceOf(ErroDadosInvalidos);
      await expect(
        plat.criarEmpresa(admin, { nomeCadastro: "X", nome: "" }),
      ).rejects.toBeInstanceOf(ErroDadosInvalidos);
      await expect(
        plat.criarEmpresa(admin, { nomeCadastro: "X", nome: "Y", fuso: "Marte/Olympus" }),
      ).rejects.toBeInstanceOf(ErroDadosInvalidos);
    });

    it("app.empresa_id volta ao valor anterior mesmo quando a criação falha (savepoint)", async () => {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.empresa_id', $1, true)", [empresa]);
        await c.query("SAVEPOINT s");
        await expect(
          c.query("SELECT plataforma.criar_empresa($1, 'X', 'Y', 'Marte/Olympus')", [admin]),
        ).rejects.toMatchObject({ code: "22023" });
        await c.query("ROLLBACK TO s");
        const r = await c.query<{ v: string }>("SELECT current_setting('app.empresa_id') AS v");
        expect(r.rows[0]?.v).toBe(empresa);
        await c.query("ROLLBACK");
      } finally {
        await c.query("ROLLBACK").catch(() => undefined);
        c.release();
      }
    });
  });

  describe("criar_conta", () => {
    it("admin cria dono e funcionário sem senha (convite), e-mail normalizado, papel/empresa coerentes", async () => {
      const d = await plat.criarConta(admin, {
        empresaId: empresa,
        email: "  Novo.Dono@Salao.TEST ",
        nome: " Maria ",
        papel: "dono",
      });
      const f = await plat.criarConta(admin, {
        empresaId: empresa,
        email: "nova.func@salao.test",
        nome: "Ana",
        papel: "funcionario",
      });
      const { rows } = await dono.query(
        "SELECT id, email, nome, papel, empresa_id, senha_hash, ativo FROM plataforma.contas WHERE id = ANY($1) ORDER BY papel",
        [[d, f]],
      );
      expect(rows).toEqual([
        {
          id: d,
          email: "novo.dono@salao.test",
          nome: "Maria",
          papel: "dono",
          empresa_id: empresa,
          senha_hash: null,
          ativo: true,
        },
        {
          id: f,
          email: "nova.func@salao.test",
          nome: "Ana",
          papel: "funcionario",
          empresa_id: empresa,
          senha_hash: null,
          ativo: true,
        },
      ]);
      expect(await eventos("conta_criada")).toHaveLength(2);
      // Convite pendente: ainda não entra.
      expect((await plat.credencialParaLogin("novo.dono@salao.test"))?.senhaHash).toBeNull();
    });

    it("convite: o token nasce na mesma transação da conta (30 min, sem IP) e define a senha", async () => {
      const convite = novoToken();
      const id = await plat.criarConta(admin, {
        empresaId: empresa,
        email: "convidado@salao.test",
        nome: "Convidado",
        papel: "dono",
        conviteTokenHash: convite.hash,
      });
      const { rows } = await dono.query<{
        conta_id: string;
        token_hash: Buffer;
        minutos: string;
        ip: string | null;
      }>(
        `SELECT conta_id, token_hash, extract(epoch FROM expira_em - criado_em) / 60 AS minutos,
                host(ip_pedido) AS ip
           FROM plataforma.tokens_redefinicao`,
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]?.conta_id).toBe(id);
      expect(rows[0]?.token_hash.equals(convite.hash)).toBe(true);
      expect(Number(rows[0]?.minutos)).toBe(30);
      expect(rows[0]?.ip).toBeNull();
      expect(await eventos("redefinicao_pedida")).toHaveLength(1);
      const novoHash =
        "$argon2id$v=19$m=19456,t=2,p=1$bm92b3NhbHRub3Zvc2FsdA$bm92by1oYXNoLWRlLWV4ZW1wbG8tMDEyMzQ1Njc4OTA";
      expect(await plat.redefinirSenha(convite.hash, novoHash)).toBe(id);
    });

    it("convite sem permissão ou inválido: nada é criado (nem conta, nem token)", async () => {
      const e = {
        empresaId: empresa,
        email: "sem@salao.test",
        nome: "Sem",
        papel: "dono",
        conviteTokenHash: novoToken().hash,
      } as const;
      await expect(plat.criarConta(sDono, e)).rejects.toBeInstanceOf(ErroSemPermissao);
      await expect(plat.criarConta(novoToken().hash, e)).rejects.toBeInstanceOf(ErroSemPermissao);
      await expect(
        plat.criarConta(admin, { ...e, conviteTokenHash: Buffer.from("em claro") }),
      ).rejects.toThrow(TypeError);
      await expect(
        dono.query("SELECT 1 FROM plataforma.contas WHERE email = 'sem@salao.test'"),
      ).resolves.toMatchObject({ rowCount: 0 });
      expect((await dono.query("SELECT 1 FROM plataforma.tokens_redefinicao")).rowCount).toBe(0);
    });

    it("o admin cria 12 convites seguidos sem esbarrar no limite por IP (que é só para pedidos anônimos)", async () => {
      for (let i = 0; i < 12; i++) {
        await plat.criarConta(admin, {
          empresaId: empresa,
          email: `pessoa${i}@salao.test`,
          nome: `Pessoa ${i}`,
          papel: "funcionario",
          conviteTokenHash: novoToken().hash,
        });
      }
      expect((await dono.query("SELECT 1 FROM plataforma.tokens_redefinicao")).rowCount).toBe(12);
    });

    it("dono, funcionário e sessão inválida: ErroSemPermissao", async () => {
      const e = { empresaId: empresa, email: "x@s.test", nome: "X", papel: "funcionario" } as const;
      await expect(plat.criarConta(sDono, e)).rejects.toBeInstanceOf(ErroSemPermissao);
      await expect(plat.criarConta(sFunc, e)).rejects.toBeInstanceOf(ErroSemPermissao);
      await expect(plat.criarConta(novoToken().hash, e)).rejects.toBeInstanceOf(ErroSemPermissao);
      expect(await plat.credencialParaLogin("x@s.test")).toBeNull();
    });

    it("não cria admin_axiordos nem papel desconhecido", async () => {
      for (const papel of ["admin_axiordos", "gerente", ""]) {
        await expect(
          plat.criarConta(admin, {
            empresaId: empresa,
            email: "y@s.test",
            nome: "Y",
            papel: papel as "dono",
          }),
          papel,
        ).rejects.toBeInstanceOf(ErroDadosInvalidos);
      }
      expect(await plat.credencialParaLogin("y@s.test")).toBeNull();
    });

    it("empresa inexistente: ErroEmpresaInexistente; e-mail repetido (qualquer caixa): ErroEmailJaCadastrado", async () => {
      await expect(
        plat.criarConta(admin, {
          empresaId: parseEmpresaId("01950000-0000-7000-8000-000000000000"),
          email: "z@s.test",
          nome: "Z",
          papel: "dono",
        }),
      ).rejects.toBeInstanceOf(ErroEmpresaInexistente);
      await expect(
        plat.criarConta(admin, {
          empresaId: empresa,
          email: "DONO@s.test",
          nome: "Z",
          papel: "dono",
        }),
      ).rejects.toBeInstanceOf(ErroEmailJaCadastrado);
    });

    it("e-mail ou nome inválidos: ErroDadosInvalidos", async () => {
      for (const email of ["sem-arroba", "@s.test", "a@", ""]) {
        await expect(
          plat.criarConta(admin, { empresaId: empresa, email, nome: "Z", papel: "dono" }),
          email,
        ).rejects.toBeInstanceOf(ErroDadosInvalidos);
      }
      await expect(
        plat.criarConta(admin, {
          empresaId: empresa,
          email: "ok@s.test",
          nome: "  ",
          papel: "dono",
        }),
      ).rejects.toBeInstanceOf(ErroDadosInvalidos);
    });

    it("app.empresa_id não vaza da checagem de empresa", async () => {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        await c.query("SELECT plataforma.criar_conta($1, $2, 'v@s.test', 'V', 'dono')", [
          admin,
          empresa,
        ]);
        const r = await c.query<{ v: string | null }>(
          "SELECT nullif(current_setting('app.empresa_id', true), '') AS v",
        );
        expect(r.rows[0]?.v).toBeNull();
        await c.query("ROLLBACK");
      } finally {
        await c.query("ROLLBACK").catch(() => undefined);
        c.release();
      }
    });
  });

  describe("listar_empresas", () => {
    it("admin vê as empresas criadas, mais recentes primeiro; outros papéis: ErroSemPermissao", async () => {
      expect(await plat.listarEmpresas(admin)).toEqual([]);
      const a = await plat.criarEmpresa(admin, { nomeCadastro: "A LTDA", nome: "A" });
      await dono.query(
        "UPDATE plataforma.empresas SET criada_em = criada_em - interval '1 day' WHERE id = $1",
        [a],
      );
      const b = await plat.criarEmpresa(admin, { nomeCadastro: "B LTDA", nome: "B" });
      const lista = await plat.listarEmpresas(admin);
      expect(lista.map((e) => [e.id, e.nomeCadastro])).toEqual([
        [b, "B LTDA"],
        [a, "A LTDA"],
      ]);
      expect(lista[0]?.criadaEm).toBeInstanceOf(Date);
      await expect(plat.listarEmpresas(sDono)).rejects.toBeInstanceOf(ErroSemPermissao);
      await expect(plat.listarEmpresas(sFunc)).rejects.toBeInstanceOf(ErroSemPermissao);
      await expect(plat.listarEmpresas(novoToken().hash)).rejects.toBeInstanceOf(ErroSemPermissao);
    });
  });

  describe("atuar_em_empresa", () => {
    it("admin passa a atuar numa empresa existente (inclusive criada fora do admin) e pode deixar de atuar", async () => {
      expect((await plat.sessaoPorToken(admin))?.empresaAtuacaoId).toBeNull();
      await plat.atuarEmEmpresa(admin, empresa);
      expect((await plat.sessaoPorToken(admin))?.empresaAtuacaoId).toBe(empresa);
      const nova = await plat.criarEmpresa(admin, { nomeCadastro: "N", nome: "N" });
      await plat.atuarEmEmpresa(admin, nova);
      expect((await plat.sessaoPorToken(admin))?.empresaAtuacaoId).toBe(nova);
      await plat.atuarEmEmpresa(admin, null);
      expect((await plat.sessaoPorToken(admin))?.empresaAtuacaoId).toBeNull();
      expect(await eventos("atuacao_definida")).toHaveLength(3);
    });

    it("só atua na sessão informada (outra sessão do admin não muda)", async () => {
      const outra = (await abrirSessaoDe(plat, idAdmin)).hash;
      await plat.atuarEmEmpresa(admin, empresa);
      expect((await plat.sessaoPorToken(outra))?.empresaAtuacaoId).toBeNull();
    });

    it("empresa inexistente: ErroEmpresaInexistente e a atuação anterior fica", async () => {
      await plat.atuarEmEmpresa(admin, empresa);
      await expect(
        plat.atuarEmEmpresa(admin, parseEmpresaId("01950000-0000-7000-8000-000000000000")),
      ).rejects.toBeInstanceOf(ErroEmpresaInexistente);
      expect((await plat.sessaoPorToken(admin))?.empresaAtuacaoId).toBe(empresa);
    });

    it("dono e funcionário: ErroSemPermissao e nada muda na sessão", async () => {
      await expect(plat.atuarEmEmpresa(sDono, empresa)).rejects.toBeInstanceOf(ErroSemPermissao);
      await expect(plat.atuarEmEmpresa(sFunc, empresa)).rejects.toBeInstanceOf(ErroSemPermissao);
      expect((await plat.sessaoPorToken(sDono))?.empresaAtuacaoId).toBeNull();
      expect((await plat.sessaoPorToken(sFunc))?.empresaAtuacaoId).toBeNull();
      expect(await eventos("atuacao_definida")).toHaveLength(0);
    });

    it("sessão revogada de admin não atua", async () => {
      await plat.encerrarSessao(admin);
      await expect(plat.atuarEmEmpresa(admin, empresa)).rejects.toBeInstanceOf(ErroSemPermissao);
    });

    it("app.empresa_id não vaza da checagem de empresa", async () => {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.empresa_id', $1, true)", [empresa]);
        await c.query("SELECT plataforma.atuar_em_empresa($1, $2)", [admin, empresa]);
        const r = await c.query<{ v: string }>("SELECT current_setting('app.empresa_id') AS v");
        expect(r.rows[0]?.v).toBe(empresa);
        await c.query("ROLLBACK");
      } finally {
        await c.query("ROLLBACK").catch(() => undefined);
        c.release();
      }
    });
  });
});
