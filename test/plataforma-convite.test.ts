import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ErroDadosInvalidos,
  ErroEmailJaCadastrado,
  ErroLimiteConvites,
  ErroProfissionalInativo,
  ErroProfissionalInexistente,
  ErroProfissionalJaTemConta,
  ErroSemPermissao,
} from "../src/db/index.ts";
import { criarPlataforma, type Plataforma } from "../src/db/plataforma.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  type Ambiente,
  abrirAmbiente,
  fecharAmbiente,
  limparTudo,
  semearEmpresa,
  semearProfissional,
  semearServico,
} from "./ajudantes/agenda.ts";
import { abrirApp, criarConta, HASH_EXEMPLO } from "./ajudantes/banco.ts";
import { abrirSessaoDe, novoToken, varrerPlataforma } from "./ajudantes/plataforma.ts";
import { contaDeProfissional } from "./ajudantes/profissional.ts";

let ag: Ambiente;
let plat: Plataforma;
let empA: EmpresaId;
let empB: EmpresaId;
let servA: string;
let ju: string;
let beto: string;
let inativo: string;
let profB: string;
let hashDono: Buffer;
let hashDonoB: Buffer;
let hashAdmin: Buffer;
let contaDonoA: string;

beforeAll(async () => {
  ag = await abrirAmbiente(8);
  plat = criarPlataforma(ag.pool);
});
afterAll(async () => {
  await fecharAmbiente(ag);
});
beforeEach(async () => {
  await limparTudo(ag);
  empA = await semearEmpresa(ag, { nome: "Salão da Ju" });
  empB = await semearEmpresa(ag, { nome: "Oficina do Beto" });
  servA = await semearServico(ag, empA);
  ju = await semearProfissional(ag, empA, { nome: "Ju", servicos: [servA] });
  beto = await semearProfissional(ag, empA, { nome: "Beto", servicos: [servA] });
  inativo = await semearProfissional(ag, empA, { nome: "Inativo", ativo: false });
  profB = await semearProfissional(ag, empB, { nome: "Zé" });
  contaDonoA = await criarConta(ag.dono, { email: "dono@a.test", empresaId: empA, papel: "dono" });
  const donoB = await criarConta(ag.dono, { email: "dono@b.test", empresaId: empB, papel: "dono" });
  const admin = await criarConta(ag.dono, { email: "adm@ax.test", papel: "admin_axiordos" });
  hashDono = (await abrirSessaoDe(plat, contaDonoA)).hash;
  hashDonoB = (await abrirSessaoDe(plat, donoB)).hash;
  hashAdmin = (await abrirSessaoDe(plat, admin)).hash;
});

const convidar = (
  profissionalId: string,
  email: string,
  hash: Buffer = hashDono,
  token = novoToken(),
) =>
  plat.convidarProfissional(hash, {
    profissionalId,
    email,
    conviteTokenHash: token.hash,
  });

async function contaPorEmail(email: string) {
  const { rows } = await ag.dono.query<{
    id: string;
    papel: string;
    empresa_id: string;
    profissional_id: string | null;
    senha_hash: string | null;
    ativo: boolean;
  }>(
    "SELECT id, papel, empresa_id, profissional_id, senha_hash, ativo FROM plataforma.contas WHERE email = $1",
    [email],
  );
  return rows[0];
}

/** Cria N profissionais ativos novos na empresa A (nomes distintos). */
async function semearVarios(n: number): Promise<string[]> {
  const lista: string[] = [];
  for (let i = 0; i < n; i += 1) {
    lista.push(await semearProfissional(ag, empA, { nome: `Extra ${i + 1}` }));
  }
  return lista;
}

describe("convite do profissional: fluxo e dados gravados", () => {
  it("cria conta de funcionário ligada, sem senha, com token de 30 minutos e evento só com ids", async () => {
    const t = novoToken();
    const r = await convidar(ju, "ju@a.test", hashDono, t);
    expect(r.situacao).toBe("convidada");
    const c = await contaPorEmail("ju@a.test");
    expect(c).toMatchObject({
      id: r.contaId,
      papel: "funcionario",
      empresa_id: empA,
      profissional_id: ju,
      senha_hash: null,
      ativo: true,
    });
    const tk = await ag.dono.query<{ dur: string; usado: Date | null; invalidado: Date | null }>(
      `SELECT (expira_em - criado_em)::text AS dur, usado_em AS usado, invalidado_em AS invalidado
         FROM plataforma.tokens_redefinicao WHERE conta_id = $1 AND token_hash = $2`,
      [r.contaId, t.hash],
    );
    expect(tk.rows).toEqual([{ dur: "00:30:00", usado: null, invalidado: null }]);

    const ev = await ag.dono.query<{
      conta_id: string;
      empresa_id: string;
      detalhe: Record<string, string>;
    }>(
      "SELECT conta_id, empresa_id, detalhe FROM plataforma.eventos_acesso WHERE tipo = 'convite_profissional'",
    );
    expect(ev.rows).toHaveLength(1);
    expect(ev.rows[0]).toMatchObject({ conta_id: contaDonoA, empresa_id: empA });
    expect(ev.rows[0]?.detalhe).toMatchObject({
      conta_id: r.contaId,
      profissional_id: ju,
      situacao: "convidada",
    });
    // O e-mail só existe em contas.email; o token só como hash.
    expect(await varrerPlataforma(ag.dono, "ju@a.test")).toEqual(["contas.email"]);
    expect(await varrerPlataforma(ag.dono, t.token)).toEqual([]);
  });

  it("normaliza o e-mail (maiúsculas e espaços)", async () => {
    await convidar(ju, "  Ju@A.Test ");
    expect(await contaPorEmail("ju@a.test")).toBeTruthy();
  });

  it("a conta do convite usa o nome do profissional", async () => {
    await convidar(ju, "ju@a.test");
    const { rows } = await ag.dono.query<{ nome: string }>(
      "SELECT nome FROM plataforma.contas WHERE email = 'ju@a.test'",
    );
    expect(rows[0]?.nome).toBe("Ju");
  });

  it("a sessão do funcionário traz o profissionalId; a do dono traz null", async () => {
    await convidar(ju, "ju@a.test");
    const c = await contaPorEmail("ju@a.test");
    // Define uma senha direto e abre a sessão pelo caminho da aplicação.
    await ag.dono.query("UPDATE plataforma.contas SET senha_hash = $2 WHERE id = $1", [
      c?.id,
      "$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$ZXhlbXBsby1kZS1oYXNoLW5hby1yZWFsLTAxMjM0NTY3",
    ]);
    const s = await abrirSessaoDe(plat, c?.id ?? "");
    expect((await plat.sessaoPorToken(s.hash))?.profissionalId).toBe(ju);
    expect((await plat.sessaoPorToken(hashDono))?.profissionalId).toBeNull();
  });
});

describe("convite do profissional: recusas", () => {
  it("e-mail que já tem conta (dono, outra empresa, funcionário já ligado): ErroEmailJaCadastrado", async () => {
    await expect(convidar(ju, "dono@a.test")).rejects.toBeInstanceOf(ErroEmailJaCadastrado);
    await expect(convidar(ju, "dono@b.test")).rejects.toBeInstanceOf(ErroEmailJaCadastrado);
    await contaDeProfissional(ag.dono, {
      email: "f@a.test",
      empresaId: empA,
      profissionalId: beto,
    });
    await expect(convidar(ju, "f@a.test")).rejects.toBeInstanceOf(ErroEmailJaCadastrado);
    // Nada foi criado para a Ju.
    expect(await contaPorEmail("dono@b.test")).toBeTruthy();
    const n = await ag.dono.query("SELECT 1 FROM plataforma.contas WHERE profissional_id = $1", [
      ju,
    ]);
    expect(n.rowCount).toBe(0);
  });

  it("e-mail repetido de convite anterior: ErroEmailJaCadastrado", async () => {
    await convidar(ju, "ju@a.test");
    await expect(convidar(beto, "ju@a.test")).rejects.toBeInstanceOf(ErroEmailJaCadastrado);
  });

  it("profissional de outra empresa ou que não existe: ErroProfissionalInexistente", async () => {
    await expect(convidar(profB, "x@a.test")).rejects.toBeInstanceOf(ErroProfissionalInexistente);
    await expect(
      convidar("0198f6a0-0000-7000-8000-0000000000ff", "x@a.test"),
    ).rejects.toBeInstanceOf(ErroProfissionalInexistente);
    expect(await contaPorEmail("x@a.test")).toBeUndefined();
  });

  it("profissional inativo: ErroProfissionalInativo", async () => {
    await expect(convidar(inativo, "x@a.test")).rejects.toBeInstanceOf(ErroProfissionalInativo);
    expect(await contaPorEmail("x@a.test")).toBeUndefined();
  });

  it("profissional que já tem conta: ErroProfissionalJaTemConta", async () => {
    await convidar(ju, "ju@a.test");
    await expect(convidar(ju, "outro@a.test")).rejects.toBeInstanceOf(ErroProfissionalJaTemConta);
    expect(await contaPorEmail("outro@a.test")).toBeUndefined();
  });

  it("e-mail mal formado: ErroDadosInvalidos", async () => {
    for (const ruim of ["", "sem-arroba", "@sem-usuario", "a@", `${"x".repeat(250)}@a.test`]) {
      await expect(convidar(ju, ruim), ruim.slice(0, 20)).rejects.toBeInstanceOf(
        ErroDadosInvalidos,
      );
    }
  });

  it("token de hash que não tem 32 bytes é recusado no banco", async () => {
    await expect(
      ag.pool.query("SELECT * FROM plataforma.convidar_profissional($1, $2, $3, $4)", [
        hashDono,
        ju,
        "ju@a.test",
        Buffer.from("curto"),
      ]),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      ag.pool.query("SELECT * FROM plataforma.convidar_profissional($1, $2, $3, NULL)", [
        hashDono,
        ju,
        "ju@a.test",
      ]),
    ).rejects.toMatchObject({ code: "22023" });
    expect(await contaPorEmail("ju@a.test")).toBeUndefined();
  });

  it("só o dono convida: funcionário, administrador, sessão revogada e sessão inexistente dão ErroSemPermissao", async () => {
    const f = await contaDeProfissional(ag.dono, {
      email: "f@a.test",
      empresaId: empA,
      profissionalId: beto,
      senhaHash: HASH_EXEMPLO,
    });
    const hashF = (await abrirSessaoDe(plat, f)).hash;
    await expect(convidar(ju, "x@a.test", hashF)).rejects.toBeInstanceOf(ErroSemPermissao);
    await expect(convidar(ju, "x@a.test", hashAdmin)).rejects.toBeInstanceOf(ErroSemPermissao);
    // Administrador atuando na empresa também não convida.
    await plat.atuarEmEmpresa(hashAdmin, empA);
    await expect(convidar(ju, "x@a.test", hashAdmin)).rejects.toBeInstanceOf(ErroSemPermissao);
    await expect(convidar(ju, "x@a.test", novoToken().hash)).rejects.toBeInstanceOf(
      ErroSemPermissao,
    );
    await plat.encerrarSessao(hashDono);
    await expect(convidar(ju, "x@a.test", hashDono)).rejects.toBeInstanceOf(ErroSemPermissao);
    expect(await contaPorEmail("x@a.test")).toBeUndefined();
  });

  it("o dono de B não convida o profissional de A", async () => {
    await expect(convidar(ju, "x@b.test", hashDonoB)).rejects.toBeInstanceOf(
      ErroProfissionalInexistente,
    );
  });
});

describe("convite do profissional: limites por empresa (hora e dia)", () => {
  it("o 11º convite na hora dá ErroLimiteConvites (SQLSTATE 54000) e não cria nada", async () => {
    const extras = await semearVarios(11);
    for (let i = 0; i < 10; i += 1) {
      const r = await convidar(extras[i] ?? "", `p${i}@a.test`);
      expect(r.situacao).toBe("convidada");
    }
    await expect(convidar(extras[10] ?? "", "p10@a.test")).rejects.toBeInstanceOf(
      ErroLimiteConvites,
    );
    await expect(
      ag.pool.query("SELECT * FROM plataforma.convidar_profissional($1, $2, $3, $4)", [
        hashDono,
        extras[10],
        "p10@a.test",
        novoToken().hash,
      ]),
    ).rejects.toMatchObject({ code: "54000" });
    expect(await contaPorEmail("p10@a.test")).toBeUndefined();
    // Outra empresa não é afetada.
    const r = await plat.convidarProfissional(hashDonoB, {
      profissionalId: profB,
      email: "ze@b.test",
      conviteTokenHash: novoToken().hash,
    });
    expect(r.situacao).toBe("convidada");
  });

  it("30 convites no dia (fora da última hora) bloqueiam o próximo", async () => {
    // 30 eventos de há 3 horas: a hora está livre, o dia está cheio.
    await ag.dono.query(
      `INSERT INTO plataforma.eventos_acesso (tipo, empresa_id, momento)
       SELECT 'convite_profissional', $1, now() - interval '3 hours' FROM generate_series(1, 30)`,
      [empA],
    );
    await expect(convidar(ju, "ju@a.test")).rejects.toBeInstanceOf(ErroLimiteConvites);
    // 29 eventos: ainda passa.
    await ag.dono.query(
      "DELETE FROM plataforma.eventos_acesso WHERE id IN (SELECT id FROM plataforma.eventos_acesso WHERE tipo = 'convite_profissional' LIMIT 1)",
    );
    await expect(convidar(ju, "ju@a.test")).resolves.toMatchObject({ situacao: "convidada" });
  });

  it("convites com mais de um dia não contam", async () => {
    await ag.dono.query(
      `INSERT INTO plataforma.eventos_acesso (tipo, empresa_id, momento)
       SELECT 'convite_profissional', $1, now() - interval '25 hours' FROM generate_series(1, 40)`,
      [empA],
    );
    await expect(convidar(ju, "ju@a.test")).resolves.toMatchObject({ situacao: "convidada" });
  });

  it("existe o índice parcial de eventos_acesso para a contagem", async () => {
    const { rows } = await ag.dono.query<{ def: string }>(
      `SELECT indexdef AS def FROM pg_indexes
        WHERE schemaname = 'plataforma' AND tablename = 'eventos_acesso' AND indexdef LIKE '%convite_profissional%'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.def).toMatch(/\(empresa_id, momento\)/);
  });
});

describe("convite do profissional: ramo ligar", () => {
  it("funcionário ativo da mesma empresa, sem vínculo: só liga, sem token novo", async () => {
    const f = await contaDeProfissional(ag.dono, {
      email: "f@a.test",
      empresaId: empA,
      profissionalId: null,
    });
    const r = await convidar(ju, "f@a.test");
    expect(r).toEqual({ contaId: f, situacao: "ligada" });
    expect((await contaPorEmail("f@a.test"))?.profissional_id).toBe(ju);
    const tokens = await ag.dono.query("SELECT 1 FROM plataforma.tokens_redefinicao");
    expect(tokens.rowCount).toBe(0);
    const ev = await ag.dono.query<{ detalhe: Record<string, string> }>(
      "SELECT detalhe FROM plataforma.eventos_acesso WHERE tipo = 'convite_profissional'",
    );
    expect(ev.rows[0]?.detalhe).toMatchObject({
      situacao: "ligada",
      profissional_id: ju,
      conta_id: f,
    });
  });

  it("não liga: conta inativa, de outra empresa, dono, admin ou já ligada (23505, nada muda)", async () => {
    await contaDeProfissional(ag.dono, {
      email: "off@a.test",
      empresaId: empA,
      profissionalId: null,
      ativo: false,
    });
    await contaDeProfissional(ag.dono, {
      email: "fb@b.test",
      empresaId: empB,
      profissionalId: null,
    });
    await contaDeProfissional(ag.dono, {
      email: "lig@a.test",
      empresaId: empA,
      profissionalId: beto,
    });
    for (const email of ["off@a.test", "fb@b.test", "dono@a.test", "adm@ax.test", "lig@a.test"]) {
      await expect(convidar(ju, email), email).rejects.toBeInstanceOf(ErroEmailJaCadastrado);
    }
    const n = await ag.dono.query("SELECT 1 FROM plataforma.contas WHERE profissional_id = $1", [
      ju,
    ]);
    expect(n.rowCount).toBe(0);
  });

  it("ligar a um profissional que já tem conta é recusado", async () => {
    await convidar(ju, "ju@a.test");
    await contaDeProfissional(ag.dono, {
      email: "f@a.test",
      empresaId: empA,
      profissionalId: null,
    });
    await expect(convidar(ju, "f@a.test")).rejects.toBeInstanceOf(ErroProfissionalJaTemConta);
  });

  it("ligar também conta no limite por hora", async () => {
    const extras = await semearVarios(10);
    for (let i = 0; i < 10; i += 1) {
      await contaDeProfissional(ag.dono, {
        email: `l${i}@a.test`,
        empresaId: empA,
        profissionalId: null,
      });
      await convidar(extras[i] ?? "", `l${i}@a.test`);
    }
    await contaDeProfissional(ag.dono, {
      email: "l10@a.test",
      empresaId: empA,
      profissionalId: null,
    });
    await expect(convidar(ju, "l10@a.test")).rejects.toBeInstanceOf(ErroLimiteConvites);
  });
});

describe("convite do profissional: e-mail em uso conta no limite (sem enumeração livre)", () => {
  it("10 tentativas com e-mails já existentes: a 11ª (qualquer e-mail) dá limite", async () => {
    await contaDeProfissional(ag.dono, {
      email: "f@a.test",
      empresaId: empA,
      profissionalId: beto,
    });
    const existentes = ["dono@a.test", "dono@b.test", "adm@ax.test", "f@a.test"];
    for (let i = 0; i < 10; i += 1) {
      await expect(convidar(ju, existentes[i % existentes.length] ?? "")).rejects.toBeInstanceOf(
        ErroEmailJaCadastrado,
      );
    }
    const ev = await ag.dono.query<{ detalhe: Record<string, unknown> }>(
      "SELECT detalhe FROM plataforma.eventos_acesso WHERE tipo = 'convite_profissional'",
    );
    expect(ev.rowCount).toBe(10);
    for (const e of ev.rows) {
      expect(e.detalhe).toEqual({ profissional_id: ju, situacao: "recusada" });
    }
    expect(JSON.stringify(ev.rows)).not.toMatch(/@/);
    await expect(convidar(ju, "novo@a.test")).rejects.toBeInstanceOf(ErroLimiteConvites);
    expect(await contaPorEmail("novo@a.test")).toBeUndefined();
  });

  it("contexto restaurado: erro dentro de SAVEPOINT não deixa empresa/profissional trocados", async () => {
    const c = await ag.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.empresa_id', $1, true)", [empB]);
      await c.query("SELECT set_config('app.profissional_id', $1, true)", [profB]);
      await c.query("SAVEPOINT s1");
      await expect(
        c.query("SELECT * FROM plataforma.convidar_profissional($1, $2, $3, $4)", [
          hashDono,
          "0198f6a0-0000-7000-8000-0000000000ff",
          "x@a.test",
          novoToken().hash,
        ]),
      ).rejects.toMatchObject({ code: "P0002" });
      await c.query("ROLLBACK TO SAVEPOINT s1");
      const r = await c.query<{ e: string; p: string }>(
        "SELECT current_setting('app.empresa_id', true) AS e, current_setting('app.profissional_id', true) AS p",
      );
      expect(r.rows[0]).toEqual({ e: empB, p: profB });
      // Também no caminho de sucesso (dentro da mesma transação).
      await c.query("SELECT * FROM plataforma.convidar_profissional($1, $2, $3, $4)", [
        hashDono,
        ju,
        "ok@a.test",
        novoToken().hash,
      ]);
      const r2 = await c.query<{ e: string; p: string }>(
        "SELECT current_setting('app.empresa_id', true) AS e, current_setting('app.profissional_id', true) AS p",
      );
      expect(r2.rows[0]).toEqual({ e: empB, p: profB });
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });
});

describe("convite do profissional: concorrência", () => {
  it("dois convites simultâneos para o MESMO profissional: só um passa", async () => {
    const r = await Promise.allSettled([convidar(ju, "um@a.test"), convidar(ju, "dois@a.test")]);
    const ok = r.filter((x) => x.status === "fulfilled");
    const falhas = r.filter((x) => x.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(falhas).toHaveLength(1);
    expect((falhas[0] as PromiseRejectedResult).reason).toBeInstanceOf(ErroProfissionalJaTemConta);
    const n = await ag.dono.query("SELECT 1 FROM plataforma.contas WHERE profissional_id = $1", [
      ju,
    ]);
    expect(n.rowCount).toBe(1);
  });

  it("dois convites simultâneos com o MESMO e-mail para profissionais diferentes: só um passa", async () => {
    const r = await Promise.allSettled([
      convidar(ju, "mesmo@a.test"),
      convidar(beto, "mesmo@a.test"),
    ]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const falha = r.find((x) => x.status === "rejected") as PromiseRejectedResult;
    expect(falha.reason).toBeInstanceOf(ErroEmailJaCadastrado);
    const n = await ag.dono.query("SELECT 1 FROM plataforma.contas WHERE email = 'mesmo@a.test'");
    expect(n.rowCount).toBe(1);
  });

  it("14 convites simultâneos: no máximo 10 passam (limite por hora) e nenhum a mais", async () => {
    const extras = await semearVarios(14);
    const r = await Promise.allSettled(extras.map((p, i) => convidar(p, `c${i}@a.test`)));
    const ok = r.filter((x) => x.status === "fulfilled");
    const limite = r.filter(
      (x) => x.status === "rejected" && x.reason instanceof ErroLimiteConvites,
    );
    expect(ok).toHaveLength(10);
    expect(limite).toHaveLength(4);
    const n = await ag.dono.query(
      "SELECT 1 FROM plataforma.eventos_acesso WHERE tipo = 'convite_profissional'",
    );
    expect(n.rowCount).toBe(10);
  });
});

describe("restrições da conta ligada (CHECK, FK, UNIQUE)", () => {
  it("só funcionário pode ter profissional_id: dono com vínculo dá 23514", async () => {
    await expect(
      ag.dono.query("UPDATE plataforma.contas SET profissional_id = $1 WHERE id = $2", [
        ju,
        contaDonoA,
      ]),
    ).rejects.toMatchObject({ code: "23514", constraint: "contas_profissional_so_funcionario" });
  });

  it("profissional de outra empresa dá 23503 (FK composta)", async () => {
    const f = await contaDeProfissional(ag.dono, {
      email: "f@a.test",
      empresaId: empA,
      profissionalId: null,
    });
    await expect(
      ag.dono.query("UPDATE plataforma.contas SET profissional_id = $1 WHERE id = $2", [profB, f]),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("dois funcionários para o mesmo profissional dão 23505", async () => {
    await contaDeProfissional(ag.dono, { email: "f1@a.test", empresaId: empA, profissionalId: ju });
    await expect(
      contaDeProfissional(ag.dono, { email: "f2@a.test", empresaId: empA, profissionalId: ju }),
    ).rejects.toMatchObject({ code: "23505", constraint: "contas_profissional_key" });
  });
});

describe("acesso_dos_profissionais e alterar_acesso_profissional", () => {
  it("lista só quem tem conta, com a situação certa; só o dono da empresa vê", async () => {
    expect(await plat.acessoDosProfissionais(hashDono)).toEqual([]);
    await convidar(ju, "ju@a.test");
    const beto2 = await contaDeProfissional(ag.dono, {
      email: "beto@a.test",
      empresaId: empA,
      profissionalId: beto,
    });
    expect(
      (await plat.acessoDosProfissionais(hashDono)).sort((x, y) => x.email.localeCompare(y.email)),
    ).toEqual([
      { profissionalId: beto, email: "beto@a.test", situacao: "ativo" },
      { profissionalId: ju, email: "ju@a.test", situacao: "convite_pendente" },
    ]);
    await plat.alterarAcessoProfissional(hashDono, beto, false);
    const depois = await plat.acessoDosProfissionais(hashDono);
    expect(depois.find((x) => x.profissionalId === beto)?.situacao).toBe("suspenso");
    expect(beto2).toBeTruthy();
    // Dono de B não vê nada de A; administrador e funcionário recebem ErroSemPermissao.
    expect(await plat.acessoDosProfissionais(hashDonoB)).toEqual([]);
    await expect(plat.acessoDosProfissionais(hashAdmin)).rejects.toBeInstanceOf(ErroSemPermissao);
    await expect(plat.acessoDosProfissionais(novoToken().hash)).rejects.toBeInstanceOf(
      ErroSemPermissao,
    );
  });

  it("tirar o acesso: conta inativa, sessões revogadas e tokens invalidados; devolver reativa só a conta", async () => {
    const t = novoToken();
    const r = await convidar(ju, "ju@a.test", hashDono, t);
    // Dá senha e abre uma sessão para provar a revogação.
    await ag.dono.query("UPDATE plataforma.contas SET senha_hash = $2 WHERE id = $1", [
      r.contaId,
      "$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$ZXhlbXBsby1kZS1oYXNoLW5hby1yZWFsLTAxMjM0NTY3",
    ]);
    const s = await abrirSessaoDe(plat, r.contaId);
    expect(await plat.sessaoPorToken(s.hash)).not.toBeNull();

    expect(await plat.alterarAcessoProfissional(hashDono, ju, false)).toBe(true);
    expect((await contaPorEmail("ju@a.test"))?.ativo).toBe(false);
    expect(await plat.sessaoPorToken(s.hash)).toBeNull();
    const tk = await ag.dono.query<{ invalidado: Date | null }>(
      "SELECT invalidado_em AS invalidado FROM plataforma.tokens_redefinicao WHERE conta_id = $1",
      [r.contaId],
    );
    expect(tk.rows[0]?.invalidado).not.toBeNull();
    // Conta suspensa não pede redefinição nem abre sessão.
    expect(
      await plat.pedirRedefinicao({
        email: "ju@a.test",
        tokenHash: novoToken().hash,
        ip: "10.0.0.1",
      }),
    ).toBeNull();

    expect(await plat.alterarAcessoProfissional(hashDono, ju, true)).toBe(true);
    expect((await contaPorEmail("ju@a.test"))?.ativo).toBe(true);
    // A sessão antiga continua morta.
    expect(await plat.sessaoPorToken(s.hash)).toBeNull();
    // O vínculo permanece.
    expect((await contaPorEmail("ju@a.test"))?.profissional_id).toBe(ju);
  });

  it("profissional sem conta, de outra empresa ou inexistente: false; sem permissão: ErroSemPermissao", async () => {
    expect(await plat.alterarAcessoProfissional(hashDono, ju, false)).toBe(false);
    await convidar(ju, "ju@a.test");
    expect(await plat.alterarAcessoProfissional(hashDonoB, ju, false)).toBe(false);
    expect((await contaPorEmail("ju@a.test"))?.ativo).toBe(true);
    expect(
      await plat.alterarAcessoProfissional(hashDono, "0198f6a0-0000-7000-8000-0000000000ff", false),
    ).toBe(false);
    await expect(plat.alterarAcessoProfissional(hashAdmin, ju, false)).rejects.toBeInstanceOf(
      ErroSemPermissao,
    );
    expect((await contaPorEmail("ju@a.test"))?.ativo).toBe(true);
  });
});

describe("as funções novas do cofre restauram o contexto e não aceitam chamada direta indevida", () => {
  let c: pg.Client;
  beforeEach(async () => {
    c = await abrirApp();
  });
  afterAll(async () => {
    await c?.end().catch(() => undefined);
  });

  it("app.empresa_id e app.profissional_id voltam ao valor de antes (com e sem valor anterior)", async () => {
    const lerContexto = async () => {
      const r = await c.query<{ e: string; p: string }>(
        `SELECT coalesce(current_setting('app.empresa_id', true), '') AS e,
                coalesce(current_setting('app.profissional_id', true), '') AS p`,
      );
      return r.rows[0];
    };
    await c.query("BEGIN");
    try {
      // Sem valor anterior: continua sem valor (vazio é o mesmo que nenhum).
      await c.query("SELECT * FROM plataforma.convidar_profissional($1, $2, $3, $4)", [
        hashDono,
        ju,
        "ju@a.test",
        novoToken().hash,
      ]);
      expect(await lerContexto()).toEqual({ e: "", p: "" });
      // Com valor anterior: o mesmo valor depois, também em função que lê profissionais.
      await c.query(
        "SELECT set_config('app.empresa_id', $1, true), set_config('app.profissional_id', $2, true)",
        [empB, profB],
      );
      await c.query("SELECT * FROM plataforma.convidar_profissional($1, $2, $3, $4)", [
        hashDono,
        beto,
        "beto@a.test",
        novoToken().hash,
      ]);
      expect(await lerContexto()).toEqual({ e: empB, p: profB });
      await c.query("SELECT plataforma.alterar_acesso_profissional($1, $2, true)", [hashDono, ju]);
      await c.query("SELECT * FROM plataforma.acesso_dos_profissionais($1)", [hashDono]);
      expect(await lerContexto()).toEqual({ e: empB, p: profB });
    } finally {
      await c.query("ROLLBACK");
    }
  });

  it("dono_da_sessao é interna: o app não a executa", async () => {
    await expect(
      c.query("SELECT * FROM plataforma.dono_da_sessao($1)", [hashDono]),
    ).rejects.toThrow(/permission denied/);
  });

  it("as 3 funções novas: definer, search_path fixo, sem PUBLIC, EXECUTE só do app", async () => {
    const { rows } = await ag.dono.query<{
      nome: string;
      definer: boolean;
      config: string[] | null;
      publico: boolean;
      app: boolean;
    }>(
      `SELECT p.proname AS nome, p.prosecdef AS definer, p.proconfig AS config,
              has_function_privilege('public', p.oid, 'EXECUTE') AS publico,
              has_function_privilege('zapat_app', p.oid, 'EXECUTE') AS app
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'plataforma'
          AND p.proname IN ('convidar_profissional', 'acesso_dos_profissionais',
                            'alterar_acesso_profissional', 'dono_da_sessao')
        ORDER BY 1`,
    );
    expect(rows.map((r) => r.nome)).toEqual([
      "acesso_dos_profissionais",
      "alterar_acesso_profissional",
      "convidar_profissional",
      "dono_da_sessao",
    ]);
    for (const r of rows) {
      expect(r.definer, r.nome).toBe(true);
      expect(r.config, r.nome).toContain("search_path=pg_catalog");
      expect(r.publico, r.nome).toBe(false);
      expect(r.app, r.nome).toBe(r.nome !== "dono_da_sessao");
    }
  });
});
