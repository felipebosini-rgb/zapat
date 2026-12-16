import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  gradeDoDia as gradeDaDisponibilidade,
  diaDeHoje as hojeDaEmpresa,
} from "../src/db/disponibilidade.ts";
import {
  diasDoLink,
  gradeDoDia,
  nomeDaEmpresa,
  profissionaisDoServico,
  servicosDoLink,
} from "../src/db/link-publico.ts";
import { criarPlataforma, ErroSemPermissao, type Plataforma } from "../src/db/plataforma.ts";
import { DIAS_LINK_PUBLICO } from "../src/dominio/agenda.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { gerarCodigoLink, pareceCodigoLink } from "../src/seguranca/token.ts";
import {
  type Ambiente,
  abrirAmbiente,
  cenarioBasico,
  cifradoDeTeste,
  comoDonoAtor,
  erroDe,
  fecharAmbiente,
  inserirAgendamento,
  inserirBloqueio,
  limparTudo,
  semearEmpresa,
  semearProfissional,
  semearServico,
} from "./ajudantes/agenda.ts";
import {
  auditoriaDoLink,
  gradeEsperada,
  maisDias,
  plataformaDe,
  semearLink,
  sessaoDe,
  sp,
} from "./ajudantes/link.ts";
import { novoToken } from "./ajudantes/plataforma.ts";

let a: Ambiente;
let plat: Plataforma;

beforeAll(async () => {
  a = await abrirAmbiente();
  plat = plataformaDe(a);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const NULO = "00000000-0000-0000-0000-000000000000";

/** Chama empresa_do_link direto no SQL, como zapat_app (sem a barreira de formato do TypeScript). */
async function empresaDoLinkSql(codigo: string | null) {
  const { rows } = await a.pool.query<{ empresa_id: string; mostrar_precos: boolean }>(
    "SELECT * FROM plataforma.empresa_do_link($1)",
    [codigo],
  );
  return rows;
}

async function desativarEmpresa(empresa: EmpresaId): Promise<void> {
  await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query("UPDATE public.empresas SET ativo = false WHERE id = $1", [empresa]),
  );
}

/** Roda `fn` numa conexão do app, com ou sem contexto de empresa, e devolve o contexto no fim. */
async function contextoDepois(
  antes: EmpresaId | null,
  fn: (c: import("pg").PoolClient) => Promise<unknown>,
): Promise<string | null> {
  const c = await a.pool.connect();
  try {
    await c.query("BEGIN");
    if (antes !== null) {
      await c.query("SELECT set_config('app.empresa_id', $1, true)", [antes]);
    }
    await fn(c);
    const { rows } = await c.query<{ v: string | null }>(
      "SELECT nullif(current_setting('app.empresa_id', true), '') AS v",
    );
    return rows[0]?.v ?? null;
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    c.release();
  }
}

describe("código do link (Node)", () => {
  it("gera 22 caracteres base64url, diferentes a cada chamada, e reconhece o formato", () => {
    const codigos = new Set(Array.from({ length: 200 }, () => gerarCodigoLink()));
    expect(codigos.size).toBe(200);
    for (const c of codigos) {
      expect(c).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(pareceCodigoLink(c)).toBe(true);
    }
    for (const ruim of [
      "",
      "curto",
      "a".repeat(21),
      "a".repeat(23),
      `${"a".repeat(21)}+`,
      `${"a".repeat(21)}/`,
      `${"a".repeat(21)}=`,
      `${"a".repeat(21)}\n`,
      ` ${"a".repeat(21)}`,
      null,
      undefined,
      42,
    ]) {
      expect(pareceCodigoLink(ruim), JSON.stringify(ruim)).toBe(false);
    }
  });
});

describe("B1. empresa_do_link: casos negativos", () => {
  it("só o link ativo de empresa ativa devolve a empresa (e se mostra preços)", async () => {
    const empresa = await semearEmpresa(a);
    const codigo = await semearLink(a.dono, empresa, { mostrarPrecos: true });
    expect(await empresaDoLinkSql(codigo)).toEqual([{ empresa_id: empresa, mostrar_precos: true }]);
    expect(await plat.empresaDoLink(codigo)).toEqual({ empresaId: empresa, mostrarPrecos: true });
  });

  it("código inexistente: nenhuma linha", async () => {
    await semearLink(a.dono, await semearEmpresa(a));
    expect(await empresaDoLinkSql(gerarCodigoLink())).toEqual([]);
    expect(await plat.empresaDoLink(gerarCodigoLink())).toBeNull();
  });

  it("link desligado: nenhuma linha", async () => {
    const empresa = await semearEmpresa(a);
    const codigo = await semearLink(a.dono, empresa, { ativo: false });
    expect(await empresaDoLinkSql(codigo)).toEqual([]);
    expect(await plat.empresaDoLink(codigo)).toBeNull();
  });

  it("empresa inativa: nenhuma linha", async () => {
    const empresa = await semearEmpresa(a);
    const codigo = await semearLink(a.dono, empresa);
    await desativarEmpresa(empresa);
    expect(await empresaDoLinkSql(codigo)).toEqual([]);
    expect(await plat.empresaDoLink(codigo)).toBeNull();
  });

  it("código antigo (trocado por gerar novo): nenhuma linha; o novo vale", async () => {
    const empresa = await semearEmpresa(a);
    const dono = await sessaoDe(a, plat, "dono@a.test", "dono", empresa);
    const primeiro = await plat.gerarLink(dono.hash);
    expect(await plat.empresaDoLink(primeiro.codigo)).toEqual({
      empresaId: empresa,
      mostrarPrecos: false,
    });
    const segundo = await plat.gerarLink(dono.hash);
    expect(segundo.codigo).not.toBe(primeiro.codigo);
    expect(await plat.empresaDoLink(primeiro.codigo)).toBeNull();
    expect(await empresaDoLinkSql(primeiro.codigo)).toEqual([]);
    expect(await plat.empresaDoLink(segundo.codigo)).toEqual({
      empresaId: empresa,
      mostrarPrecos: false,
    });
  });

  it("formato inválido: no SQL, nenhuma linha e nenhum erro; no TypeScript, null sem ir ao banco", async () => {
    await semearLink(a.dono, await semearEmpresa(a));
    for (const ruim of [
      null,
      "",
      "curto",
      "x".repeat(23),
      `${"x".repeat(21)}+`,
      `${"x".repeat(21)}\n`,
      NULO,
    ]) {
      expect(await empresaDoLinkSql(ruim), JSON.stringify(ruim)).toEqual([]);
    }
    const consulta = vi.fn();
    const sem = criarPlataforma({ query: consulta });
    for (const ruim of ["", "curto", "x".repeat(23), `${"x".repeat(21)}\n`, "x".repeat(21)]) {
      expect(await sem.empresaDoLink(ruim), JSON.stringify(ruim)).toBeNull();
    }
    expect(await sem.empresaDoLink(undefined as unknown as string)).toBeNull();
    expect(consulta).not.toHaveBeenCalled();
    // Com a forma certa, o TypeScript vai ao banco.
    await sem.empresaDoLink("x".repeat(22)).catch(() => undefined);
    expect(consulta).toHaveBeenCalledTimes(1);
  });

  it("religar volta o mesmo código (D2); desligado e religado, a mesma empresa", async () => {
    const empresa = await semearEmpresa(a);
    const dono = await sessaoDe(a, plat, "dono@a.test", "dono", empresa);
    const criado = await plat.gerarLink(dono.hash);
    const desligado = await plat.definirLinkAtivo(dono.hash, false);
    expect(desligado).toEqual({ codigo: criado.codigo, ativo: false, mostrarPrecos: false });
    expect(await plat.empresaDoLink(criado.codigo)).toBeNull();
    const religado = await plat.definirLinkAtivo(dono.hash, true);
    expect(religado).toEqual(criado);
    expect(await plat.empresaDoLink(criado.codigo)).toEqual({
      empresaId: empresa,
      mostrarPrecos: false,
    });
  });
});

describe("B2. o código de uma empresa nunca leva a outra (R2)", () => {
  it("cada código leva só à própria empresa, também com o contexto de outra na conexão", async () => {
    const ea = await semearEmpresa(a, { nome: "Empresa A" });
    const eb = await semearEmpresa(a, { nome: "Empresa B" });
    const ca = await semearLink(a.dono, ea, { mostrarPrecos: true });
    const cb = await semearLink(a.dono, eb);
    expect(await plat.empresaDoLink(ca)).toEqual({ empresaId: ea, mostrarPrecos: true });
    expect(await plat.empresaDoLink(cb)).toEqual({ empresaId: eb, mostrarPrecos: false });

    // Com o contexto de B definido na conexão, o código de A continua levando a A, e o de B a B.
    const c = await a.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.empresa_id', $1, true)", [eb]);
      const deA = await c.query("SELECT empresa_id FROM plataforma.empresa_do_link($1)", [ca]);
      expect(deA.rows).toEqual([{ empresa_id: ea }]);
      const deB = await c.query("SELECT empresa_id FROM plataforma.empresa_do_link($1)", [cb]);
      expect(deB.rows).toEqual([{ empresa_id: eb }]);
      await c.query("ROLLBACK");
    } finally {
      c.release();
    }
  });

  it("com o link de A desligado, o código de A não leva a ninguém (nem a B)", async () => {
    const ea = await semearEmpresa(a);
    const eb = await semearEmpresa(a);
    const ca = await semearLink(a.dono, ea, { ativo: false });
    await semearLink(a.dono, eb);
    expect(await plat.empresaDoLink(ca)).toBeNull();
  });

  it("o dono de A cria e troca só o link de A: o de B não muda", async () => {
    const ea = await semearEmpresa(a);
    const eb = await semearEmpresa(a);
    const cb = await semearLink(a.dono, eb, { mostrarPrecos: true });
    const donoA = await sessaoDe(a, plat, "dono@a.test", "dono", ea);
    const donoB = await sessaoDe(a, plat, "dono@b.test", "dono", eb);
    const novoA = await plat.gerarLink(donoA.hash);
    await plat.definirLinkAtivo(donoA.hash, false);
    await plat.definirPrecosLink(donoA.hash, true);
    expect(await plat.linkDaEmpresa(donoB.hash)).toEqual({
      codigo: cb,
      ativo: true,
      mostrarPrecos: true,
    });
    expect(await plat.linkDaEmpresa(donoA.hash)).toEqual({
      codigo: novoA.codigo,
      ativo: false,
      mostrarPrecos: true,
    });
    expect(await plat.empresaDoLink(cb)).toEqual({ empresaId: eb, mostrarPrecos: true });
  });
});

describe("B3. app.empresa_id é restaurado", () => {
  it("empresa_do_link: sem contexto antes, sem contexto depois; com X antes, X depois", async () => {
    const x = await semearEmpresa(a);
    const y = await semearEmpresa(a);
    const achado = await semearLink(a.dono, y);
    const desligado = await semearLink(a.dono, x, { ativo: false });
    for (const codigo of [achado, desligado, gerarCodigoLink(), "lixo"]) {
      const consulta = (c: import("pg").PoolClient) =>
        c.query("SELECT * FROM plataforma.empresa_do_link($1)", [codigo]);
      expect(await contextoDepois(null, consulta), codigo).toBeNull();
      expect(await contextoDepois(x, consulta), codigo).toBe(x);
      expect(await contextoDepois(y, consulta), codigo).toBe(y);
    }
  });

  it("as funções do dono restauram o contexto, mudando ou não", async () => {
    const x = await semearEmpresa(a);
    const y = await semearEmpresa(a);
    const dono = await sessaoDe(a, plat, "dono@x.test", "dono", x);
    const chamadas: Array<(c: import("pg").PoolClient) => Promise<unknown>> = [
      (c) => c.query("SELECT * FROM plataforma.link_da_empresa($1)", [dono.hash]),
      (c) => c.query("SELECT * FROM plataforma.gerar_link($1, $2)", [dono.hash, gerarCodigoLink()]),
      (c) => c.query("SELECT * FROM plataforma.definir_link_ativo($1, false)", [dono.hash]),
      (c) => c.query("SELECT * FROM plataforma.definir_link_ativo($1, false)", [dono.hash]),
      (c) => c.query("SELECT * FROM plataforma.definir_precos_link($1, true)", [dono.hash]),
      (c) => c.query("SELECT * FROM plataforma.definir_precos_link($1, true)", [dono.hash]),
    ];
    // A primeira chamada cria o link (gerar_link) para as seguintes terem o que mudar.
    await plat.gerarLink(dono.hash);
    for (const [i, chamada] of chamadas.entries()) {
      expect(await contextoDepois(null, chamada), `sem contexto, chamada ${i}`).toBeNull();
      expect(await contextoDepois(y, chamada), `contexto Y, chamada ${i}`).toBe(y);
    }
  });
});

describe("B4. o app não tem privilégio na tabela", () => {
  it("SELECT, INSERT, UPDATE, DELETE e TRUNCATE dão permission denied; sem ACL para app nem PUBLIC", async () => {
    const empresa = await semearEmpresa(a);
    await semearLink(a.dono, empresa);
    const app = a.pool;
    await expect(app.query("SELECT * FROM plataforma.links_agendamento")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(app.query("SELECT codigo FROM plataforma.links_agendamento")).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      app.query("INSERT INTO plataforma.links_agendamento (empresa_id, codigo) VALUES ($1, $2)", [
        empresa,
        gerarCodigoLink(),
      ]),
    ).rejects.toThrow(/permission denied/);
    await expect(app.query("UPDATE plataforma.links_agendamento SET ativo = true")).rejects.toThrow(
      /permission denied/,
    );
    await expect(app.query("DELETE FROM plataforma.links_agendamento")).rejects.toThrow(
      /permission denied/,
    );
    await expect(app.query("TRUNCATE plataforma.links_agendamento")).rejects.toThrow(
      /permission denied/,
    );
    const { rows } = await a.dono.query<{ objeto: string }>(
      `SELECT c.relname AS objeto
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         CROSS JOIN LATERAL aclexplode(c.relacl) x
        WHERE n.nspname = 'plataforma' AND c.relname = 'links_agendamento'
          AND (x.grantee = 0 OR x.grantee = 'zapat_app'::regrole)`,
    );
    expect(rows).toEqual([]);
    // A tabela não está sob RLS por empresa de propósito (acesso só por função definer).
    const rls = await a.dono.query<{ rls: boolean; forca: boolean }>(
      `SELECT relrowsecurity AS rls, relforcerowsecurity AS forca FROM pg_class
        WHERE oid = 'plataforma.links_agendamento'::regclass`,
    );
    expect(rls.rows[0]).toEqual({ rls: false, forca: false });
  });

  it("a função interna gestor_da_sessao não é chamável pelo app", async () => {
    await expect(
      a.pool.query("SELECT * FROM plataforma.gestor_da_sessao('\\x00'::bytea)"),
    ).rejects.toThrow(/permission denied/);
  });
});

describe("B5. catálogo das funções do link", () => {
  const INTERFACE = [
    "definir_link_ativo(bytea,boolean)",
    "definir_precos_link(bytea,boolean)",
    "empresa_do_link(text)",
    "gerar_link(bytea,text)",
    "link_da_empresa(bytea)",
  ];

  it("definer, dono zapat_owner, search_path fixo, sem EXECUTE para PUBLIC; app só nas de interface", async () => {
    const { rows } = await a.dono.query<{
      assinatura: string;
      dono: string;
      definer: boolean;
      config: string[] | null;
      publico: number;
      app: boolean;
    }>(
      `SELECT p.proname || '(' || replace(oidvectortypes(p.proargtypes), ' ', '') || ')' AS assinatura,
              r.rolname AS dono, p.prosecdef AS definer, p.proconfig AS config,
              (SELECT count(*)::int FROM aclexplode(p.proacl) x WHERE x.grantee = 0) AS publico,
              has_function_privilege('zapat_app', p.oid, 'EXECUTE') AS app
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         JOIN pg_roles r ON r.oid = p.proowner
        WHERE n.nspname = 'plataforma'
          AND p.proname IN ('gestor_da_sessao', 'empresa_do_link', 'link_da_empresa', 'gerar_link',
                            'definir_link_ativo', 'definir_precos_link')
        ORDER BY 1`,
    );
    expect(rows.map((r) => r.assinatura)).toEqual([...INTERFACE, "gestor_da_sessao(bytea)"].sort());
    for (const f of rows) {
      expect(f.dono, f.assinatura).toBe("zapat_owner");
      expect(f.definer, f.assinatura).toBe(true);
      expect(f.config, f.assinatura).toContain("search_path=pg_catalog");
      expect(f.publico, f.assinatura).toBe(0);
      expect(f.app, f.assinatura).toBe(INTERFACE.includes(f.assinatura));
    }
  });

  it("a coluna do código e as restrições existem como no plano", async () => {
    const { rows } = await a.dono.query<{ conname: string; def: string }>(
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid = 'plataforma.links_agendamento'::regclass AND contype <> 'n'
        ORDER BY conname`,
    );
    expect(rows.map((r) => r.conname)).toEqual(
      [
        "links_agendamento_codigo_formato",
        "links_agendamento_codigo_key",
        "links_agendamento_pkey",
        "links_agendamento_empresa_id_fkey",
      ].sort(),
    );
    expect(rows.find((r) => r.conname === "links_agendamento_codigo_formato")?.def).toContain(
      "[A-Za-z0-9_-]{22}",
    );
    const colunas = await a.dono.query<{ column_name: string; column_default: string | null }>(
      `SELECT column_name, column_default FROM information_schema.columns
        WHERE table_schema = 'plataforma' AND table_name = 'links_agendamento'
          AND column_name IN ('ativo', 'mostrar_precos')
        ORDER BY column_name`,
    );
    expect(colunas.rows).toEqual([
      { column_name: "ativo", column_default: "true" },
      { column_name: "mostrar_precos", column_default: "false" },
    ]);
  });
});

describe("B6. permissões das funções do dono (42501)", () => {
  it("funcionário, sessão desconhecida, sessão revogada, conta inativa e administrador sem atuação são recusados", async () => {
    const empresa = await semearEmpresa(a);
    const dono = await sessaoDe(a, plat, "dono@a.test", "dono", empresa);
    await plat.gerarLink(dono.hash);
    const func = await sessaoDe(a, plat, "func@a.test", "funcionario", empresa);
    const admin = await sessaoDe(a, plat, "admin@x.test", "admin_axiordos");
    const revogada = await sessaoDe(a, plat, "rev@a.test", "dono", empresa);
    await plat.encerrarSessao(revogada.hash);
    const inativa = await sessaoDe(a, plat, "off@a.test", "dono", empresa);
    await a.dono.query("UPDATE plataforma.contas SET ativo = false WHERE id = $1", [
      inativa.contaId,
    ]);
    const desconhecida = novoToken().hash;

    const antes = await plat.linkDaEmpresa(dono.hash);
    for (const [quem, hash] of [
      ["funcionário", func.hash],
      ["sessão desconhecida", desconhecida],
      ["sessão revogada", revogada.hash],
      ["conta inativa", inativa.hash],
      ["administrador sem atuação", admin.hash],
    ] as const) {
      await expect(plat.linkDaEmpresa(hash), `linkDaEmpresa: ${quem}`).rejects.toBeInstanceOf(
        ErroSemPermissao,
      );
      await expect(plat.gerarLink(hash), `gerarLink: ${quem}`).rejects.toBeInstanceOf(
        ErroSemPermissao,
      );
      await expect(
        plat.definirLinkAtivo(hash, false),
        `definirLinkAtivo: ${quem}`,
      ).rejects.toBeInstanceOf(ErroSemPermissao);
      await expect(
        plat.definirPrecosLink(hash, true),
        `definirPrecosLink: ${quem}`,
      ).rejects.toBeInstanceOf(ErroSemPermissao);
    }
    // Nada mudou, e nada foi para a auditoria além da criação.
    expect(await plat.linkDaEmpresa(dono.hash)).toEqual(antes);
    expect(await auditoriaDoLink(a.dono, empresa)).toHaveLength(1);

    // No SQL, o código do erro é 42501.
    const erro = await erroDe(
      a.pool.query("SELECT * FROM plataforma.link_da_empresa($1)", [func.hash]),
    );
    expect(erro.code).toBe("42501");
  });

  it("administrador atuando na empresa mexe no link dela e é o ator da auditoria", async () => {
    const ea = await semearEmpresa(a);
    const eb = await semearEmpresa(a);
    const admin = await sessaoDe(a, plat, "admin@x.test", "admin_axiordos");
    await plat.atuarEmEmpresa(admin.hash, ea);
    const criado = await plat.gerarLink(admin.hash);
    expect(await plat.empresaDoLink(criado.codigo)).toEqual({
      empresaId: ea,
      mostrarPrecos: false,
    });
    await plat.definirPrecosLink(admin.hash, true);
    const auditoria = await auditoriaDoLink(a.dono, ea);
    expect(auditoria.map((l) => l.ator_id)).toEqual([admin.contaId, admin.contaId]);
    // Atuando em B, o link de A fica como estava.
    await plat.atuarEmEmpresa(admin.hash, eb);
    expect(await plat.linkDaEmpresa(admin.hash)).toBeNull();
    const deB = await plat.gerarLink(admin.hash);
    expect(deB.codigo).not.toBe(criado.codigo);
    expect(await plat.empresaDoLink(criado.codigo)).toEqual({
      empresaId: ea,
      mostrarPrecos: true,
    });
    // Deixando de atuar, volta a ser recusado.
    await plat.atuarEmEmpresa(admin.hash, null);
    await expect(plat.linkDaEmpresa(admin.hash)).rejects.toBeInstanceOf(ErroSemPermissao);
  });

  it("sem link ainda: linkDaEmpresa, definirLinkAtivo e definirPrecosLink devolvem null", async () => {
    const empresa = await semearEmpresa(a);
    const dono = await sessaoDe(a, plat, "dono@a.test", "dono", empresa);
    expect(await plat.linkDaEmpresa(dono.hash)).toBeNull();
    expect(await plat.definirLinkAtivo(dono.hash, true)).toBeNull();
    expect(await plat.definirPrecosLink(dono.hash, true)).toBeNull();
    expect(await auditoriaDoLink(a.dono, empresa)).toEqual([]);
    const criado = await plat.gerarLink(dono.hash);
    expect(criado).toMatchObject({ ativo: true, mostrarPrecos: false });
    expect(pareceCodigoLink(criado.codigo)).toBe(true);
  });

  it("argumentos que não são boolean ou hash de 32 bytes viram TypeError, sem ir ao banco", async () => {
    const consulta = vi.fn();
    const sem = criarPlataforma({ query: consulta });
    await expect(
      sem.definirLinkAtivo(Buffer.alloc(32), "sim" as unknown as boolean),
    ).rejects.toThrow(TypeError);
    await expect(sem.definirPrecosLink(Buffer.alloc(32), 1 as unknown as boolean)).rejects.toThrow(
      TypeError,
    );
    await expect(sem.gerarLink(Buffer.alloc(31))).rejects.toThrow(TypeError);
    expect(consulta).not.toHaveBeenCalled();
  });

  it("p_ativo, p_mostrar e p_codigo inválidos no SQL: 22023 (ErroDadosInvalidos)", async () => {
    const empresa = await semearEmpresa(a);
    const dono = await sessaoDe(a, plat, "dono@a.test", "dono", empresa);
    for (const [sql, valores] of [
      ["SELECT * FROM plataforma.definir_link_ativo($1, NULL)", [dono.hash]],
      ["SELECT * FROM plataforma.definir_precos_link($1, NULL)", [dono.hash]],
      ["SELECT * FROM plataforma.gerar_link($1, NULL)", [dono.hash]],
      ["SELECT * FROM plataforma.gerar_link($1, 'curto')", [dono.hash]],
      ["SELECT * FROM plataforma.gerar_link($1, $2)", [dono.hash, `${"a".repeat(21)}\n`]],
    ] as const) {
      const erro = await erroDe(a.pool.query(sql, [...valores]));
      expect(erro.code, sql).toBe("22023");
    }
    expect(await plat.linkDaEmpresa(dono.hash)).toBeNull();
  });
});

describe("B7. auditoria do link, sem o código", () => {
  it("criar, trocar, desligar e mudar preços gravam {ativo, mostrar_precos, codigo_trocado}; sem mudança, nada", async () => {
    const empresa = await semearEmpresa(a);
    const dono = await sessaoDe(a, plat, "dono@a.test", "dono", empresa);
    const c1 = await plat.gerarLink(dono.hash);
    const c2 = await plat.gerarLink(dono.hash);
    await plat.definirPrecosLink(dono.hash, true);
    await plat.definirPrecosLink(dono.hash, true); // sem mudança
    await plat.definirLinkAtivo(dono.hash, false);
    await plat.definirLinkAtivo(dono.hash, false); // sem mudança
    await plat.definirLinkAtivo(dono.hash, true);
    await plat.definirPrecosLink(dono.hash, false);

    const linhas = await auditoriaDoLink(a.dono, empresa);
    const estado = (ativo: boolean, precos: boolean, trocado: boolean) => ({
      ativo,
      mostrar_precos: precos,
      codigo_trocado: trocado,
    });
    expect(linhas.map((l) => [l.acao, l.antes, l.depois])).toEqual([
      ["inserir", null, estado(true, false, true)],
      ["alterar", estado(true, false, false), estado(true, false, true)],
      ["alterar", estado(true, false, false), estado(true, true, false)],
      ["alterar", estado(true, true, false), estado(false, true, false)],
      ["alterar", estado(false, true, false), estado(true, true, false)],
      ["alterar", estado(true, true, false), estado(true, false, false)],
    ]);
    for (const l of linhas) {
      expect(l.ator_id).toBe(dono.contaId);
      expect(l.registro_id).toBe(empresa);
    }
    // O código (nenhum dos dois) não aparece em lugar nenhum da auditoria.
    const todas = JSON.stringify(linhas);
    expect(todas).not.toContain(c1.codigo);
    expect(todas).not.toContain(c2.codigo);
    // E nem como substring de qualquer texto da tabela de auditoria da empresa.
    const achados = await auditoriaTexto(empresa, [c1.codigo, c2.codigo]);
    expect(achados).toBe(0);
  });

  async function auditoriaTexto(empresa: EmpresaId, termos: string[]): Promise<number> {
    let total = 0;
    await comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
      for (const t of termos) {
        const { rows } = await c.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM public.auditoria
            WHERE antes::text LIKE '%' || $1 || '%' OR depois::text LIKE '%' || $1 || '%'
               OR tabela LIKE '%' || $1 || '%'`,
          [t],
        );
        total += rows[0]?.n ?? 0;
      }
    });
    return total;
  }

  it("a auditoria de uma empresa fica na própria empresa (RLS)", async () => {
    const ea = await semearEmpresa(a);
    const eb = await semearEmpresa(a);
    const donoA = await sessaoDe(a, plat, "dono@a.test", "dono", ea);
    await plat.gerarLink(donoA.hash);
    expect(await auditoriaDoLink(a.dono, ea)).toHaveLength(1);
    expect(await auditoriaDoLink(a.dono, eb)).toHaveLength(0);
  });
});

describe("B8. CHECK e UNIQUE da tabela", () => {
  it("só aceita 22 caracteres base64url, sem quebra de linha; padrões ativo e preços", async () => {
    const empresa = await semearEmpresa(a);
    for (const ruim of [
      "",
      "a".repeat(21),
      "a".repeat(23),
      `${"a".repeat(21)}+`,
      `${"a".repeat(21)}/`,
      `${"a".repeat(21)}=`,
      `${"a".repeat(21)}\n`,
      `${"a".repeat(21)} `,
      `${"a".repeat(20)}é`,
    ]) {
      const erro = await erroDe(
        a.dono.query(
          "INSERT INTO plataforma.links_agendamento (empresa_id, codigo) VALUES ($1, $2)",
          [empresa, ruim],
        ),
      );
      expect(erro, JSON.stringify(ruim)).toMatchObject({
        code: "23514",
        constraint: "links_agendamento_codigo_formato",
      });
    }
    const bom = `Aa0_-${"b".repeat(17)}`;
    await a.dono.query(
      "INSERT INTO plataforma.links_agendamento (empresa_id, codigo) VALUES ($1, $2)",
      [empresa, bom],
    );
    const { rows } = await a.dono.query<{ ativo: boolean; mostrar_precos: boolean }>(
      "SELECT ativo, mostrar_precos FROM plataforma.links_agendamento WHERE empresa_id = $1",
      [empresa],
    );
    expect(rows).toEqual([{ ativo: true, mostrar_precos: false }]);
  });

  it("código único no sistema todo; um link por empresa; maiúsculas contam como diferentes", async () => {
    const ea = await semearEmpresa(a);
    const eb = await semearEmpresa(a);
    const codigo = await semearLink(a.dono, ea);
    const inserir = (empresa: EmpresaId, c: string) =>
      a.dono.query(
        "INSERT INTO plataforma.links_agendamento (empresa_id, codigo) VALUES ($1, $2)",
        [empresa, c],
      );
    expect(await erroDe(inserir(eb, codigo))).toMatchObject({
      code: "23505",
      constraint: "links_agendamento_codigo_key",
    });
    expect(await erroDe(inserir(ea, gerarCodigoLink()))).toMatchObject({
      code: "23505",
      constraint: "links_agendamento_pkey",
    });
    const outroCaso = codigo === codigo.toLowerCase() ? codigo.toUpperCase() : codigo.toLowerCase();
    if (outroCaso !== codigo) {
      await inserir(eb, outroCaso);
      expect(await plat.empresaDoLink(codigo)).toMatchObject({ empresaId: ea });
      expect(await plat.empresaDoLink(outroCaso)).toMatchObject({ empresaId: eb });
    }
  });

  it("a empresa precisa existir (FK)", async () => {
    const erro = await erroDe(
      a.dono.query(
        "INSERT INTO plataforma.links_agendamento (empresa_id, codigo) VALUES ($1, $2)",
        ["01900000-0000-7000-8000-000000000000", gerarCodigoLink()],
      ),
    );
    expect(erro.code).toBe("23503");
  });
});

// ---------------------------------------------------------------------------------------------
// Grade do dia e vitrine (R12)
// ---------------------------------------------------------------------------------------------

const MARCADORES = {
  tituloBloqueio: "SEGREDO-TITULO-7f3a",
  descricaoBloqueio: "SEGREDO-DESCRICAO-91bc",
  cliente: "SEGREDO-CLIENTE-2d4e",
  observacao: "SEGREDO-OBSERVACAO-c5a8",
  motivo: "SEGREDO-MOTIVO-03ff",
  descricaoServico: "SEGREDO-DESCSERV-b6d1",
  endereco: "SEGREDO-ENDERECO-48ae",
  profissionalInativo: "SEGREDO-PROFINATIVO-e7c2",
  servicoInativo: "SEGREDO-SERVINATIVO-5b90",
  empresaB: "SEGREDO-EMPRESAB-1a2b",
  servicoB: "SEGREDO-SERVICOB-3c4d",
} as const;

describe("G1. grade do dia", () => {
  it("devolve só inicio, rotulo e livre; compromisso pessoal e agendamento dão a mesma grade", async () => {
    const c = await cenarioBasico(a);
    const hoje = (await hojeDaEmpresa(c.empresa)) as string;
    const D = maisDias(hoje, 2);
    const p2 = await semearProfissional(a, c.empresa, { nome: "Bia", servicos: [c.servico] });

    await inserirBloqueio(a, {
      empresa: c.empresa,
      profissional: c.profissional,
      inicio: sp(D, "10:00"),
      fim: sp(D, "11:00"),
      titulo: MARCADORES.tituloBloqueio,
      descricao: MARCADORES.descricaoBloqueio,
    });
    await inserirAgendamento(a, {
      empresa: c.empresa,
      profissional: p2,
      servico: c.servico,
      inicio: sp(D, "10:00"),
      fim: sp(D, "11:00"),
      cliente: MARCADORES.cliente,
      observacao: MARCADORES.observacao,
    });

    const comBloqueio = await gradeDoDia(c.empresa, {
      servicoId: c.servico,
      profissionalId: c.profissional,
      dia: D,
    });
    const comAgendamento = await gradeDoDia(c.empresa, {
      servicoId: c.servico,
      profissionalId: p2,
      dia: D,
    });

    // Compromisso pessoal e agendamento no mesmo horário: respostas idênticas, byte a byte.
    expect(JSON.stringify(comBloqueio)).toBe(JSON.stringify(comAgendamento));
    expect(comBloqueio.length).toBeGreaterThan(20);

    // Só (inicio, rotulo, livre), nessa forma.
    for (const h of comBloqueio) {
      expect(Object.keys(h).sort()).toEqual(["inicio", "livre", "rotulo"]);
      expect(h.inicio).toBeInstanceOf(Date);
      expect(typeof h.livre).toBe("boolean");
      expect(h.rotulo).toMatch(/^\d{2}:\d{2}$/);
      expect(h.inicio.getTime()).toBe(sp(D, h.rotulo).getTime());
    }
    // Em ordem, sem repetição, e com o conteúdo esperado.
    const instantes = comBloqueio.map((h) => h.inicio.getTime());
    expect(instantes).toEqual([...new Set(instantes)].sort((x, y) => x - y));
    expect(comBloqueio.map((h) => [h.rotulo, h.livre])).toEqual([
      ...gradeEsperada(30, [["10:00", "11:00"]]),
    ]);

    // Nenhum texto dos compromissos aparece na resposta (R12).
    const texto = JSON.stringify(comBloqueio) + JSON.stringify(comAgendamento);
    for (const m of Object.values(MARCADORES)) {
      expect(texto).not.toContain(m);
    }
  });

  it("agendamento cancelado (com motivo) libera o horário e o motivo não aparece", async () => {
    const c = await cenarioBasico(a);
    const hoje = (await hojeDaEmpresa(c.empresa)) as string;
    const D = maisDias(hoje, 3);
    const id = await inserirAgendamento(a, {
      empresa: c.empresa,
      profissional: c.profissional,
      servico: c.servico,
      inicio: sp(D, "14:00"),
      fim: sp(D, "15:00"),
      cliente: MARCADORES.cliente,
    });
    const antes = await gradeDoDia(c.empresa, {
      servicoId: c.servico,
      profissionalId: c.profissional,
      dia: D,
    });
    expect(antes.find((h) => h.rotulo === "14:00")?.livre).toBe(false);
    await a.comEmpresa(
      c.empresa,
      (tx) =>
        tx.query(
          "UPDATE public.agendamentos SET status = 'cancelado', motivo_cancelamento = $2 WHERE id = $1",
          [id, cifradoDeTeste(c.empresa, "agendamentos.motivo_cancelamento", MARCADORES.motivo)],
        ),
      { atorId: a.ator },
    );
    const depois = await gradeDoDia(c.empresa, {
      servicoId: c.servico,
      profissionalId: c.profissional,
      dia: D,
    });
    expect(depois.map((h) => [h.rotulo, h.livre])).toEqual([...gradeEsperada(30, [])]);
    expect(JSON.stringify(depois)).not.toContain(MARCADORES.motivo);
    expect(JSON.stringify(depois)).not.toContain(MARCADORES.cliente);
  });

  it("a duração vem do serviço: serviço de 60 minutos fecha mais horários", async () => {
    const c = await cenarioBasico(a);
    const longo = await semearServico(a, c.empresa, { nome: "Coloração", duracaoMin: 60 });
    await a.comEmpresa(
      c.empresa,
      (tx) =>
        tx.query(
          `INSERT INTO public.profissionais_servicos (empresa_id, profissional_id, servico_id)
           VALUES ($1, $2, $3)`,
          [c.empresa, c.profissional, longo],
        ),
      { atorId: a.ator },
    );
    const D = maisDias((await hojeDaEmpresa(c.empresa)) as string, 2);
    const grade = await gradeDoDia(c.empresa, {
      servicoId: longo,
      profissionalId: c.profissional,
      dia: D,
    });
    expect(grade.map((h) => [h.rotulo, h.livre])).toEqual([...gradeEsperada(60, [])]);
    // 11:15 já não cabe antes da pausa (60 min); 11:00 cabe.
    expect(grade.find((h) => h.rotulo === "11:00")?.livre).toBe(true);
    expect(grade.find((h) => h.rotulo === "11:15")?.livre).toBe(false);
  });

  it("encaixe colado: o fim de uma ocupação fora da grade de 15 minutos é um horário livre", async () => {
    const c = await cenarioBasico(a);
    const D = maisDias((await hojeDaEmpresa(c.empresa)) as string, 2);
    await inserirBloqueio(a, {
      empresa: c.empresa,
      profissional: c.profissional,
      inicio: sp(D, "09:20"),
      fim: sp(D, "10:10"),
    });
    const grade = await gradeDoDia(c.empresa, {
      servicoId: c.servico,
      profissionalId: c.profissional,
      dia: D,
    });
    expect(grade.map((h) => [h.rotulo, h.livre])).toEqual([
      ...gradeEsperada(30, [["09:20", "10:10"]]),
    ]);
    expect(grade.find((h) => h.rotulo === "10:10")?.livre).toBe(true);
  });

  it("antecedência mínima: horários dentro dela aparecem, como indisponíveis", async () => {
    const c = await cenarioBasico(a, { antecedenciaMin: 10_080 });
    const hoje = (await hojeDaEmpresa(c.empresa)) as string;
    const dentro = await gradeDoDia(c.empresa, {
      servicoId: c.servico,
      profissionalId: c.profissional,
      dia: maisDias(hoje, 2),
    });
    expect(dentro.length).toBeGreaterThan(20);
    expect(dentro.every((h) => !h.livre)).toBe(true);
    const fora = await gradeDoDia(c.empresa, {
      servicoId: c.servico,
      profissionalId: c.profissional,
      dia: maisDias(hoje, 9),
    });
    expect(fora.some((h) => h.livre)).toBe(true);
  });

  it("hoje: a grade começa em agora (relógio do banco) e o que está dentro da antecedência é indisponível", async () => {
    const c = await cenarioBasico(a);
    const hoje = (await hojeDaEmpresa(c.empresa)) as string;
    const antes = Date.now();
    const grade = await gradeDoDia(c.empresa, {
      servicoId: c.servico,
      profissionalId: c.profissional,
      dia: hoje,
    });
    const depois = Date.now();
    for (const h of grade) {
      expect(h.inicio.getTime()).toBeGreaterThanOrEqual(antes - 60_000);
      if (h.inicio.getTime() < antes + 60 * 60_000 - 60_000) {
        expect(h.livre, h.rotulo).toBe(false);
      }
      if (h.livre) {
        expect(h.inicio.getTime()).toBeGreaterThanOrEqual(depois + 59 * 60_000);
      }
    }
    expect(
      await gradeDoDia(c.empresa, {
        servicoId: c.servico,
        profissionalId: c.profissional,
        dia: maisDias(hoje, -1),
      }),
    ).toEqual([]);
  });

  it("argumentos extras (ignorar, agora, duração, passo) não têm efeito", async () => {
    const c = await cenarioBasico(a);
    const D = maisDias((await hojeDaEmpresa(c.empresa)) as string, 2);
    const ag = await inserirAgendamento(a, {
      empresa: c.empresa,
      profissional: c.profissional,
      servico: c.servico,
      inicio: sp(D, "10:00"),
      fim: sp(D, "11:00"),
    });
    const limpa = { servicoId: c.servico, profissionalId: c.profissional, dia: D };
    const esperado = await gradeDoDia(c.empresa, limpa);
    const suja = {
      ...limpa,
      ignorar: ag,
      ignorarAgendamentoId: ag,
      agora: new Date("2020-01-01T00:00:00Z"),
      duracao: 5,
      duracaoMin: 5,
      passo: 1,
      passoMin: 1,
    };
    const com = await gradeDoDia(c.empresa, suja);
    expect(JSON.stringify(com)).toBe(JSON.stringify(esperado));
    expect(com.find((h) => h.rotulo === "10:00")?.livre).toBe(false);
    // A mesma função, vista pelos dois módulos.
    expect(gradeDaDisponibilidade).toBe(gradeDoDia);
  });
});

describe("G2. listas vazias", () => {
  it("serviço inativo, inexistente ou de outra empresa; profissional inativo, que não faz o serviço, inexistente ou de outra empresa; ids e dia inválidos", async () => {
    const c = await cenarioBasico(a);
    const D = maisDias((await hojeDaEmpresa(c.empresa)) as string, 2);
    const ok = { servicoId: c.servico, profissionalId: c.profissional, dia: D };
    expect((await gradeDoDia(c.empresa, ok)).length).toBeGreaterThan(0);

    const outraEmpresa = await semearEmpresa(a, { nome: "Outra" });
    const servicoB = await semearServico(a, outraEmpresa);
    const profB = await semearProfissional(a, outraEmpresa, { servicos: [servicoB] });
    const inativoServ = await semearServico(a, c.empresa, { nome: "Velho", ativo: false });
    const profInativo = await semearProfissional(a, c.empresa, {
      nome: "Zé",
      ativo: false,
      servicos: [c.servico, inativoServ],
    });
    const semServico = await semearProfissional(a, c.empresa, { nome: "Sem serviço" });
    const servicoSemQuemFaca = await semearServico(a, c.empresa, { nome: "Sem ninguém" });
    const outroUuid = "01900000-0000-7000-8000-000000000001";

    const casos: Array<[string, Partial<typeof ok>]> = [
      ["serviço inativo", { servicoId: inativoServ, profissionalId: profInativo }],
      ["serviço inativo com profissional ativo", { servicoId: inativoServ }],
      ["serviço inexistente", { servicoId: outroUuid }],
      ["serviço de outra empresa", { servicoId: servicoB }],
      ["profissional inativo", { profissionalId: profInativo }],
      ["profissional que não faz o serviço", { profissionalId: semServico }],
      ["serviço que ninguém faz", { servicoId: servicoSemQuemFaca }],
      ["profissional inexistente", { profissionalId: outroUuid }],
      ["profissional de outra empresa", { profissionalId: profB }],
      ["serviço e profissional de outra empresa", { servicoId: servicoB, profissionalId: profB }],
      ["id de serviço inválido", { servicoId: "nao-e-uuid" }],
      ["id de profissional inválido", { profissionalId: "' OR 1=1 --" }],
      ["dia inválido", { dia: "2027-02-30" }],
      ["dia em outro formato", { dia: "05/01/2027" }],
      ["dia vazio", { dia: "" }],
    ];
    for (const [nome, troca] of casos) {
      expect(await gradeDoDia(c.empresa, { ...ok, ...troca }), nome).toEqual([]);
    }
    // Do ponto de vista da outra empresa, os ids da primeira também não valem.
    expect(
      await gradeDoDia(outraEmpresa, {
        servicoId: c.servico,
        profissionalId: c.profissional,
        dia: D,
      }),
    ).toEqual([]);
    // Empresa sem funcionamento no dia: nada.
    const fechada = await semearEmpresa(a, { nome: "Fechada", semana: {} });
    const sv = await semearServico(a, fechada);
    const pf = await semearProfissional(a, fechada, { servicos: [sv] });
    expect(await gradeDoDia(fechada, { servicoId: sv, profissionalId: pf, dia: D })).toEqual([]);
  });

  it("desativar o profissional ou o serviço esvazia a grade; reativar traz de volta", async () => {
    const c = await cenarioBasico(a);
    const D = maisDias((await hojeDaEmpresa(c.empresa)) as string, 2);
    const q = { servicoId: c.servico, profissionalId: c.profissional, dia: D };
    expect((await gradeDoDia(c.empresa, q)).length).toBeGreaterThan(0);
    await a.comEmpresa(
      c.empresa,
      (tx) =>
        tx.query("UPDATE public.profissionais SET ativo = false WHERE id = $1", [c.profissional]),
      { atorId: a.ator },
    );
    expect(await gradeDoDia(c.empresa, q)).toEqual([]);
    await a.comEmpresa(
      c.empresa,
      (tx) =>
        tx.query("UPDATE public.profissionais SET ativo = true WHERE id = $1", [c.profissional]),
      { atorId: a.ator },
    );
    expect((await gradeDoDia(c.empresa, q)).length).toBeGreaterThan(0);
    await a.comEmpresa(
      c.empresa,
      (tx) => tx.query("UPDATE public.servicos SET ativo = false WHERE id = $1", [c.servico]),
      { atorId: a.ator },
    );
    expect(await gradeDoDia(c.empresa, q)).toEqual([]);
  });
});

describe("G3. horizonte do link, vitrine sem dados privados", () => {
  it("60 dias: hoje+59 tem grade, hoje+60 (dia 61) vem vazio", async () => {
    expect(DIAS_LINK_PUBLICO).toBe(60);
    const c = await cenarioBasico(a);
    const hoje = (await hojeDaEmpresa(c.empresa)) as string;
    const q = (dia: string) => ({ servicoId: c.servico, profissionalId: c.profissional, dia });
    expect((await gradeDoDia(c.empresa, q(hoje))).length).toBeGreaterThanOrEqual(0);
    expect((await gradeDoDia(c.empresa, q(maisDias(hoje, 1)))).length).toBeGreaterThan(20);
    expect((await gradeDoDia(c.empresa, q(maisDias(hoje, 59)))).length).toBeGreaterThan(20);
    expect(await gradeDoDia(c.empresa, q(maisDias(hoje, 60)))).toEqual([]);
    expect(await gradeDoDia(c.empresa, q(maisDias(hoje, 61)))).toEqual([]);
    expect(await gradeDoDia(c.empresa, q(maisDias(hoje, 179)))).toEqual([]);
    expect(await gradeDoDia(c.empresa, q(maisDias(hoje, -1)))).toEqual([]);
  });

  it("diasDoLink: exatamente 60 dias, de hoje a hoje+59, no fuso da empresa", async () => {
    const c = await cenarioBasico(a);
    const hoje = (await hojeDaEmpresa(c.empresa)) as string;
    const dias = await diasDoLink(c.empresa);
    expect(dias).toHaveLength(60);
    expect(dias[0]).toBe(hoje);
    expect(dias[59]).toBe(maisDias(hoje, 59));
    expect(dias).toEqual(Array.from({ length: 60 }, (_, i) => maisDias(hoje, i)));
    // Fuso diferente: o "hoje" é o da empresa, não o do servidor.
    const tokyo = await semearEmpresa(a, { nome: "Tóquio", fuso: "Asia/Tokyo" });
    const honolulu = await semearEmpresa(a, { nome: "Honolulu", fuso: "Pacific/Honolulu" });
    expect((await diasDoLink(tokyo))[0]).toBe((await hojeDaEmpresa(tokyo)) as string);
    expect((await diasDoLink(honolulu))[0]).toBe((await hojeDaEmpresa(honolulu)) as string);
  });

  it("vitrine: nome, serviços (sem descrição, sem preço desligado) e profissionais; nenhum marcador vaza", async () => {
    const c = await cenarioBasico(a);
    // Dados privados e de outras empresas, todos com marcador.
    await comoDonoAtor(a.dono, c.empresa, a.ator, async (cl) => {
      await cl.query("UPDATE public.empresas SET endereco = $2 WHERE id = $1", [
        c.empresa,
        MARCADORES.endereco,
      ]);
      await cl.query("UPDATE public.servicos SET descricao = $2 WHERE id = $1", [
        c.servico,
        MARCADORES.descricaoServico,
      ]);
    });
    const servInativo = await semearServico(a, c.empresa, {
      nome: MARCADORES.servicoInativo,
      ativo: false,
    });
    const profInativo = await semearProfissional(a, c.empresa, {
      nome: MARCADORES.profissionalInativo,
      ativo: false,
      servicos: [c.servico, servInativo],
    });
    const semProf = await semearServico(a, c.empresa, { nome: "Sem profissional ativo" });
    await semearProfissional(a, c.empresa, {
      nome: "Só serviço órfão",
      ativo: false,
      servicos: [semProf],
    });
    const eb = await semearEmpresa(a, { nome: MARCADORES.empresaB });
    const sb = await semearServico(a, eb, { nome: MARCADORES.servicoB });
    await semearProfissional(a, eb, { nome: "Pessoa B", servicos: [sb] });
    const bia = await semearProfissional(a, c.empresa, { nome: "Bia", servicos: [c.servico] });

    const nome = await nomeDaEmpresa(c.empresa);
    const semPrecos = await servicosDoLink(c.empresa, false);
    const comPrecos = await servicosDoLink(c.empresa, true);
    const profs = await profissionaisDoServico(c.empresa, c.servico);
    const dias = await diasDoLink(c.empresa);

    expect(nome).toBe("Salão da Ju");
    expect(semPrecos).toEqual([
      { id: c.servico, nome: "Corte", duracaoMin: 30, precoCentavos: null },
    ]);
    expect(comPrecos).toEqual([
      { id: c.servico, nome: "Corte", duracaoMin: 30, precoCentavos: 5000 },
    ]);
    for (const s of [...semPrecos, ...comPrecos]) {
      expect(Object.keys(s).sort()).toEqual(["duracaoMin", "id", "nome", "precoCentavos"]);
    }
    // Só o profissional ativo; o inativo e os ids dos outros não entram.
    expect(profs).toEqual([
      { id: bia, nome: "Bia" },
      { id: c.profissional, nome: "Ju" },
    ]);
    expect(profs.some((p) => p.id === profInativo)).toBe(false);
    for (const p of profs) {
      expect(Object.keys(p).sort()).toEqual(["id", "nome"]);
    }
    // Serviço inativo, de outra empresa, sem profissional ativo e id inválido: lista vazia.
    expect(await profissionaisDoServico(c.empresa, servInativo)).toEqual([]);
    expect(await profissionaisDoServico(c.empresa, sb)).toEqual([]);
    expect(await profissionaisDoServico(c.empresa, semProf)).toEqual([]);
    expect(await profissionaisDoServico(c.empresa, "nao-e-uuid")).toEqual([]);
    // Preço desligado não vaza em nenhum formato.
    expect(JSON.stringify(semPrecos)).not.toContain("5000");
    // Empresa B: nome e serviço dela não aparecem na vitrine de A, e o contrário também.
    const tudo = JSON.stringify([nome, semPrecos, comPrecos, profs, dias]);
    for (const m of Object.values(MARCADORES)) {
      expect(tudo, m).not.toContain(m);
    }
    expect(await nomeDaEmpresa(eb)).toBe(MARCADORES.empresaB);
    expect(JSON.stringify(await servicosDoLink(eb, true))).not.toContain("Corte");
  });

  it("vitrine de empresa inexistente: nome null e listas vazias", async () => {
    await limparTudo(a);
    const fantasma = "01900000-0000-7000-8000-0000000000ff" as EmpresaId;
    expect(await nomeDaEmpresa(fantasma)).toBeNull();
    expect(await servicosDoLink(fantasma, true)).toEqual([]);
    expect(await diasDoLink(fantasma)).toEqual([]);
  });
});
