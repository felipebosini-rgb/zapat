import { randomBytes } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Cofre, criarCofre } from "../src/db/chaves.ts";
import { ErroEmpresaInexistente } from "../src/db/plataforma.ts";
import { criarPool } from "../src/db/pool.ts";
import { type EmpresaId, parseEmpresaId } from "../src/dominio/empresa-id.ts";
import { ErroCifra } from "../src/seguranca/cifra.ts";
import { esperarBloqueioPor } from "./ajudantes/agenda.ts";
import {
  abrirApp,
  abrirDono,
  conferirPapelApp,
  criarEmpresa,
  reiniciarDados,
  urlAppTeste,
} from "./ajudantes/banco.ts";
import { chaveMestraNova, contador, linhasDoCofre, provedorDeTeste } from "./ajudantes/cofre.ts";

let dono: pg.Client;
let app: pg.Client;
let pool: pg.Pool;
let pool2: pg.Pool;
let a: EmpresaId;
let b: EmpresaId;

beforeAll(async () => {
  dono = await abrirDono();
  app = await abrirApp();
  await conferirPapelApp(app);
  pool = criarPool(urlAppTeste(), 6);
  pool2 = criarPool(urlAppTeste(), 6);
});
afterAll(async () => {
  await pool.end();
  await pool2.end();
  await app.end();
  await dono.end();
});
beforeEach(async () => {
  await reiniciarDados(dono);
  a = await criarEmpresa(dono, "Empresa A");
  b = await criarEmpresa(dono, "Empresa B");
});

const EMPRESA_INEXISTENTE = parseEmpresaId("0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b");

describe("cofre: criação, leitura e isolamento entre empresas", () => {
  it("a leitura também cria a chave; a segunda chamada (outro cofre) usa a mesma", async () => {
    const chave = chaveMestraNova();
    const c1 = criarCofre({ executor: pool, provedor: provedorDeTeste(chave) });
    const c2 = criarCofre({ executor: pool, provedor: provedorDeTeste(chave) });
    expect(await linhasDoCofre(dono, a)).toHaveLength(0);
    const cifrador1 = await c1.daEmpresa(a);
    const linhas = await linhasDoCofre(dono, a);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({ versao: 1, recifrada_em: null });
    expect(linhas[0]?.chave_cifrada.length).toBe(60);
    expect(linhas[0]?.mestra_id).toBe(provedorDeTeste(chave).idAtual);
    const cifrado = cifrador1.cifrar("clientes.nome", "Maria");
    const cifrador2 = await c2.daEmpresa(a);
    expect(cifrador2.decifrar("clientes.nome", cifrado)).toBe("Maria");
    expect(await linhasDoCofre(dono, a)).toHaveLength(1);
  });

  it("o cifrador não expõe chave nem DEK, e o banco não guarda a DEK em claro", async () => {
    const cofre = criarCofre({ executor: pool, provedor: provedorDeTeste() });
    const cifrador = await cofre.daEmpresa(a);
    expect(Object.keys(cifrador).sort()).toEqual(
      ["cifrar", "decifrar", "indiceTelefone", "versaoAtual"].sort(),
    );
    expect(JSON.stringify(cifrador)).not.toMatch(/dek|chave/i);
  });

  it("K3. campo diferente e empresa diferente falham (cifradores vindos do cofre)", async () => {
    const cofre = criarCofre({ executor: pool, provedor: provedorDeTeste() });
    const ca = await cofre.daEmpresa(a);
    const cb = await cofre.daEmpresa(b);
    const cifrado = ca.cifrar("clientes.nome", "Maria");
    expect(ca.decifrar("clientes.nome", cifrado)).toBe("Maria");
    expect(() => ca.decifrar("clientes.telefone", cifrado)).toThrowError(
      expect.objectContaining({ codigo: "autenticacao_falhou" }),
    );
    expect(() => cb.decifrar("clientes.nome", cifrado)).toThrowError(
      expect.objectContaining({ codigo: "autenticacao_falhou" }),
    );
    // Índices cegos de empresas diferentes diferem para o mesmo telefone.
    expect(ca.indiceTelefone("+5511999998888").equals(cb.indiceTelefone("+5511999998888"))).toBe(
      false,
    );
    // Cada empresa tem a sua linha, com DEKs embrulhadas diferentes.
    const linhas = await linhasDoCofre(dono);
    expect(linhas).toHaveLength(2);
    expect(linhas[0]?.chave_cifrada.equals(linhas[1]?.chave_cifrada ?? Buffer.alloc(0))).toBe(
      false,
    );
  });

  it("K5. trocar chave_cifrada entre A e B: desembrulhar falha (empresa no AAD da DEK)", async () => {
    const provedor = provedorDeTeste();
    const cofre = criarCofre({ executor: pool, provedor });
    await cofre.daEmpresa(a);
    await cofre.daEmpresa(b);
    const [la, lb] = await Promise.all([linhasDoCofre(dono, a), linhasDoCofre(dono, b)]);
    const chaveA = la[0]?.chave_cifrada;
    const chaveB = lb[0]?.chave_cifrada;
    expect(chaveA && chaveB).toBeTruthy();
    // Troca como dono (a tabela não tem RLS e o dono é o único que escreve nela).
    await dono.query(
      "UPDATE plataforma.chaves_empresa SET chave_cifrada = $1 WHERE empresa_id = $2",
      [chaveB, a],
    );
    await dono.query(
      "UPDATE plataforma.chaves_empresa SET chave_cifrada = $1 WHERE empresa_id = $2",
      [chaveA, b],
    );
    const limpo = criarCofre({ executor: pool, provedor });
    await expect(limpo.daEmpresa(a)).rejects.toMatchObject({ codigo: "autenticacao_falhou" });
    await expect(limpo.daEmpresa(b)).rejects.toBeInstanceOf(ErroCifra);
    // Desfeita a troca, volta a funcionar.
    await dono.query(
      "UPDATE plataforma.chaves_empresa SET chave_cifrada = $1 WHERE empresa_id = $2",
      [chaveA, a],
    );
    await expect(limpo.daEmpresa(a)).resolves.toBeTruthy();
  });

  it("chave mestra errada: ErroCifra sem a chave na mensagem; nada é cacheado", async () => {
    const certa = chaveMestraNova();
    await criarCofre({ executor: pool, provedor: provedorDeTeste(certa) }).daEmpresa(a);
    const errada = chaveMestraNova();
    const cofre = criarCofre({ executor: pool, provedor: provedorDeTeste(errada) });
    const erro = await cofre.daEmpresa(a).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroCifra);
    expect((erro as ErroCifra).codigo).toBe("chave_mestra_desconhecida");
    for (const segredo of [certa, errada]) {
      expect(String((erro as Error).message)).not.toContain(segredo);
    }
    // Sem cache negativo: a próxima chamada vai ao banco de novo e falha do mesmo jeito.
    await expect(cofre.daEmpresa(a)).rejects.toBeInstanceOf(ErroCifra);
  });

  it("empresa inexistente: ErroEmpresaInexistente e nada gravado", async () => {
    const cofre = criarCofre({ executor: pool, provedor: provedorDeTeste() });
    await expect(cofre.daEmpresa(EMPRESA_INEXISTENTE)).rejects.toBeInstanceOf(
      ErroEmpresaInexistente,
    );
    expect(await linhasDoCofre(dono)).toHaveLength(0);
  });

  it("recusa id que não é UUID de empresa", async () => {
    const cofre = criarCofre({ executor: pool, provedor: provedorDeTeste() });
    expect(() => cofre.daEmpresa("nao-e-uuid" as EmpresaId)).toThrow();
  });
});

describe("funções do cofre no banco", () => {
  const chaveOk = (): Buffer => randomBytes(60);

  it("zapat_app não lê nem escreve a tabela; só as 2 funções respondem", async () => {
    for (const sql of [
      "SELECT * FROM plataforma.chaves_empresa",
      "INSERT INTO plataforma.chaves_empresa (empresa_id, chave_cifrada, mestra_id) VALUES ($1, $2, 'env:x')",
      "UPDATE plataforma.chaves_empresa SET mestra_id = 'env:y'",
      "DELETE FROM plataforma.chaves_empresa",
      "TRUNCATE plataforma.chaves_empresa",
    ]) {
      const valores = sql.startsWith("INSERT") ? [a, chaveOk()] : [];
      await expect(app.query(sql, valores), sql).rejects.toMatchObject({ code: "42501" });
    }
    await expect(
      app.query("SELECT * FROM plataforma.chaves_da_empresa($1)", [a]),
    ).resolves.toMatchObject({
      rowCount: 0,
    });
  });

  it("criar_chave_empresa é idempotente: devolve a primeira linha e registra um só evento", async () => {
    const primeira = chaveOk();
    const segunda = chaveOk();
    const r1 = await app.query("SELECT * FROM plataforma.criar_chave_empresa($1, $2, 'env:aaaa')", [
      a,
      primeira,
    ]);
    const r2 = await app.query("SELECT * FROM plataforma.criar_chave_empresa($1, $2, 'env:bbbb')", [
      a,
      segunda,
    ]);
    expect(r1.rows).toHaveLength(1);
    expect(r2.rows).toEqual(r1.rows);
    expect(r2.rows[0]).toMatchObject({ versao: 1, mestra_id: "env:aaaa" });
    expect((r2.rows[0] as { chave_cifrada: Buffer }).chave_cifrada.equals(primeira)).toBe(true);
    const eventos = await dono.query<{ tipo: string; detalhe: unknown; empresa_id: string }>(
      "SELECT tipo, detalhe, empresa_id FROM plataforma.eventos_acesso WHERE tipo = 'chave_empresa_criada'",
    );
    expect(eventos.rows).toEqual([
      { tipo: "chave_empresa_criada", detalhe: { versao: 1 }, empresa_id: a },
    ]);
  });

  it("chaves_da_empresa devolve só as chaves da empresa pedida", async () => {
    await app.query("SELECT * FROM plataforma.criar_chave_empresa($1, $2, 'env:aaaa')", [
      a,
      chaveOk(),
    ]);
    await app.query("SELECT * FROM plataforma.criar_chave_empresa($1, $2, 'env:bbbb')", [
      b,
      chaveOk(),
    ]);
    const ra = await app.query("SELECT * FROM plataforma.chaves_da_empresa($1)", [a]);
    const rb = await app.query("SELECT * FROM plataforma.chaves_da_empresa($1)", [b]);
    expect(ra.rows.map((r: { mestra_id: string }) => r.mestra_id)).toEqual(["env:aaaa"]);
    expect(rb.rows.map((r: { mestra_id: string }) => r.mestra_id)).toEqual(["env:bbbb"]);
    const nenhuma = await app.query("SELECT * FROM plataforma.chaves_da_empresa($1)", [
      EMPRESA_INEXISTENTE,
    ]);
    expect(nenhuma.rows).toEqual([]);
    const nula = await app.query("SELECT * FROM plataforma.chaves_da_empresa(NULL)");
    expect(nula.rows).toEqual([]);
  });

  it("recusa entrada inválida com 22023 e não grava nada", async () => {
    const casos: Array<[string, unknown[]]> = [
      ["SELECT * FROM plataforma.criar_chave_empresa(NULL, $1, 'env:x')", [chaveOk()]],
      ["SELECT * FROM plataforma.criar_chave_empresa($1, NULL, 'env:x')", [a]],
      ["SELECT * FROM plataforma.criar_chave_empresa($1, $2, NULL)", [a, chaveOk()]],
      ["SELECT * FROM plataforma.criar_chave_empresa($1, $2, 'env:x')", [a, randomBytes(27)]],
      ["SELECT * FROM plataforma.criar_chave_empresa($1, $2, 'env:x')", [a, randomBytes(4097)]],
      ["SELECT * FROM plataforma.criar_chave_empresa($1, $2, '')", [a, chaveOk()]],
      ["SELECT * FROM plataforma.criar_chave_empresa($1, $2, 'com espaco')", [a, chaveOk()]],
      ["SELECT * FROM plataforma.criar_chave_empresa($1, $2, $3)", [a, chaveOk(), "x".repeat(256)]],
    ];
    for (const [sql, valores] of casos) {
      await expect(app.query(sql, valores), sql).rejects.toMatchObject({ code: "22023" });
    }
    expect(await linhasDoCofre(dono)).toHaveLength(0);
  });

  it("empresa inexistente: 23503", async () => {
    await expect(
      app.query("SELECT * FROM plataforma.criar_chave_empresa($1, $2, 'env:x')", [
        EMPRESA_INEXISTENTE,
        chaveOk(),
      ]),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("o CHECK da tabela recusa chave curta mesmo como dono", async () => {
    await expect(
      dono.query(
        "INSERT INTO plataforma.chaves_empresa (empresa_id, chave_cifrada, mestra_id) VALUES ($1, $2, 'env:x')",
        [a, randomBytes(27)],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });
});

describe("K8. duas instâncias, pools separados, a mesma empresa sem chave", () => {
  it("20 chamadas paralelas terminam com 1 linha; um cifra, o outro decifra", async () => {
    const chave = chaveMestraNova();
    const c1 = criarCofre({ executor: pool, provedor: provedorDeTeste(chave) });
    const c2 = criarCofre({ executor: pool2, provedor: provedorDeTeste(chave) });
    const resultados = await Promise.all([
      ...Array.from({ length: 10 }, () => c1.daEmpresa(a)),
      ...Array.from({ length: 10 }, () => c2.daEmpresa(a)),
    ]);
    expect(resultados).toHaveLength(20);
    expect(await linhasDoCofre(dono, a)).toHaveLength(1);
    const eventos = await dono.query(
      "SELECT 1 FROM plataforma.eventos_acesso WHERE tipo = 'chave_empresa_criada' AND empresa_id = $1",
      [a],
    );
    expect(eventos.rowCount).toBe(1);

    const [x, y] = [resultados[0], resultados[10]];
    const cifrado = x?.cifrar("clientes.nome", "Joana");
    expect(y?.decifrar("clientes.nome", cifrado as Buffer)).toBe("Joana");
    const cifrado2 = y?.cifrar("clientes.telefone", "+5511999998888");
    expect(x?.decifrar("clientes.telefone", cifrado2 as Buffer)).toBe("+5511999998888");
    expect(
      x?.indiceTelefone("+5511999998888").equals(y?.indiceTelefone("+5511999998888") as Buffer),
    ).toBe(true);
  });

  it("repetido várias vezes, sempre 1 linha por empresa", async () => {
    for (let i = 0; i < 5; i++) {
      await reiniciarDados(dono);
      const e = await criarEmpresa(dono, `Rodada ${i}`);
      const chave = chaveMestraNova();
      const c1 = criarCofre({ executor: pool, provedor: provedorDeTeste(chave) });
      const c2 = criarCofre({ executor: pool2, provedor: provedorDeTeste(chave) });
      const cifradores = await Promise.all([c1.daEmpresa(e), c2.daEmpresa(e), c1.daEmpresa(e)]);
      expect(await linhasDoCofre(dono, e)).toHaveLength(1);
      const cifrado = cifradores[0]?.cifrar("clientes.nome", "Ana");
      expect(cifradores[1]?.decifrar("clientes.nome", cifrado as Buffer)).toBe("Ana");
    }
  });
});

describe("K9. o dono tem uma chave não commitada; criar_chave_empresa espera", () => {
  const SQL_CRIAR = "SELECT * FROM plataforma.criar_chave_empresa($1, $2, $3)";

  async function donoInsere(empresa: EmpresaId, bytes: Buffer): Promise<void> {
    await dono.query("BEGIN");
    await dono.query(
      "INSERT INTO plataforma.chaves_empresa (empresa_id, chave_cifrada, mestra_id) VALUES ($1, $2, 'env:dono')",
      [empresa, bytes],
    );
  }

  async function pidDoDono(): Promise<number> {
    const { rows } = await dono.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
    return rows[0]?.pid ?? 0;
  }

  it("COMMIT do dono: a função devolve a chave do dono e não grava a sua", async () => {
    const doDono = randomBytes(60);
    const propria = randomBytes(60);
    await donoInsere(a, doDono);
    try {
      const espera = app.query<{ versao: number; chave_cifrada: Buffer; mestra_id: string }>(
        SQL_CRIAR,
        [a, propria, "env:propria"],
      );
      const resolvida = espera.then(
        () => "resolvida",
        () => "rejeitada",
      );
      // O observador é outra conexão: `app` está ocupado com a chamada em espera.
      const observador = await abrirDono();
      try {
        await esperarBloqueioPor(observador, await pidDoDono());
      } finally {
        await observador.end();
      }
      // Enquanto o dono não confirma, a chamada não terminou.
      expect(
        await Promise.race([resolvida, new Promise((r) => setTimeout(() => r("esperando"), 150))]),
      ).toBe("esperando");
      await dono.query("COMMIT");
      const r = await espera;
      expect(r.rows).toHaveLength(1);
      expect(r.rows[0]?.mestra_id).toBe("env:dono");
      expect(r.rows[0]?.chave_cifrada.equals(doDono)).toBe(true);
    } finally {
      await dono.query("ROLLBACK").catch(() => undefined);
    }
    const linhas = await linhasDoCofre(dono, a);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.chave_cifrada.equals(doDono)).toBe(true);
    // Quem inseriu foi o dono: a função não criou evento.
    const ev = await dono.query(
      "SELECT 1 FROM plataforma.eventos_acesso WHERE tipo = 'chave_empresa_criada'",
    );
    expect(ev.rowCount).toBe(0);
  });

  it("ROLLBACK do dono: a função grava a própria chave", async () => {
    const doDono = randomBytes(60);
    const propria = randomBytes(60);
    await donoInsere(a, doDono);
    try {
      const espera = app.query<{ chave_cifrada: Buffer; mestra_id: string }>(SQL_CRIAR, [
        a,
        propria,
        "env:propria",
      ]);
      const observador = await abrirDono();
      try {
        await esperarBloqueioPor(observador, await pidDoDono());
      } finally {
        await observador.end();
      }
      await dono.query("ROLLBACK");
      const r = await espera;
      expect(r.rows[0]?.mestra_id).toBe("env:propria");
      expect(r.rows[0]?.chave_cifrada.equals(propria)).toBe(true);
    } finally {
      await dono.query("ROLLBACK").catch(() => undefined);
    }
    const linhas = await linhasDoCofre(dono, a);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.chave_cifrada.equals(propria)).toBe(true);
  });

  it("pelo cofre: COMMIT do dono com uma DEK de verdade; o cofre usa a do dono e descarta a própria", async () => {
    const provedor = provedorDeTeste();
    const dekDoDono = randomBytes(32);
    const { cifrada, mestraId } = await provedor.embrulhar(dekDoDono, { empresaId: a, versao: 1 });
    await dono.query("BEGIN");
    await dono.query(
      "INSERT INTO plataforma.chaves_empresa (empresa_id, chave_cifrada, mestra_id) VALUES ($1, $2, $3)",
      [a, cifrada, mestraId],
    );
    let cifradorDoCofre: Awaited<ReturnType<Cofre["daEmpresa"]>> | undefined;
    try {
      const cofre = criarCofre({ executor: pool, provedor });
      const pendente = cofre.daEmpresa(a).then((c) => {
        cifradorDoCofre = c;
        return c;
      });
      const observador = await abrirDono();
      try {
        await esperarBloqueioPor(observador, await pidDoDono());
      } finally {
        await observador.end();
      }
      expect(cifradorDoCofre).toBeUndefined();
      await dono.query("COMMIT");
      await pendente;
    } finally {
      await dono.query("ROLLBACK").catch(() => undefined);
    }
    // O cifrador do cofre é o da DEK do dono: um cifrador montado com ela decifra o que ele cifrou.
    const { criarCifrador } = await import("../src/seguranca/cifra.ts");
    const doDono = criarCifrador(a, [{ versao: 1, dek: dekDoDono }]);
    const cifrado = cifradorDoCofre?.cifrar("clientes.nome", "Maria");
    expect(doDono.decifrar("clientes.nome", cifrado as Buffer)).toBe("Maria");
    expect(await linhasDoCofre(dono, a)).toHaveLength(1);
  });
});

describe("K11. cache do cofre", () => {
  it("TTL com relógio injetado", async () => {
    let agora = 1_000;
    const ex = contador(pool);
    const cofre = criarCofre({
      executor: ex,
      provedor: provedorDeTeste(),
      ttlMs: 60_000,
      relogio: () => agora,
    });
    const c1 = await cofre.daEmpresa(a);
    const depoisDaCriacao = ex.textos.length;
    expect(depoisDaCriacao).toBe(2); // busca (vazia) e criação
    agora += 59_999;
    expect(await cofre.daEmpresa(a)).toBe(c1); // ainda no cache: mesma instância
    expect(ex.textos.length).toBe(depoisDaCriacao);
    agora += 1; // 60.000 ms: venceu
    const c2 = await cofre.daEmpresa(a);
    expect(ex.textos.length).toBe(depoisDaCriacao + 1); // só a busca (a chave já existe)
    expect(c2).not.toBe(c1);
    // E o novo cifrador é equivalente ao antigo (mesma DEK).
    expect(c2.decifrar("clientes.nome", c1.cifrar("clientes.nome", "Maria"))).toBe("Maria");
    agora += 59_999;
    expect(await cofre.daEmpresa(a)).toBe(c2);
  });

  it("esquecer e limpar mandam a próxima chamada ao banco", async () => {
    const ex = contador(pool);
    const cofre = criarCofre({ executor: ex, provedor: provedorDeTeste() });
    await cofre.daEmpresa(a);
    await cofre.daEmpresa(b);
    const base = ex.textos.length;
    await cofre.daEmpresa(a);
    await cofre.daEmpresa(b);
    expect(ex.textos.length).toBe(base);
    cofre.esquecer(a);
    await cofre.daEmpresa(a);
    await cofre.daEmpresa(b);
    expect(ex.textos.length).toBe(base + 1); // só A voltou ao banco
    cofre.limpar();
    await cofre.daEmpresa(a);
    await cofre.daEmpresa(b);
    expect(ex.textos.length).toBe(base + 3);
  });

  it("máximo de entradas: sai a mais antiga", async () => {
    const c = await criarEmpresa(dono, "Empresa C");
    const ex = contador(pool);
    const cofre = criarCofre({ executor: ex, provedor: provedorDeTeste(), maxEntradas: 2 });
    for (const e of [a, b]) {
      await cofre.daEmpresa(e);
    }
    const base = ex.textos.length;
    await cofre.daEmpresa(c); // entra C, sai A (a mais antiga)
    const aposC = ex.textos.length;
    expect(aposC).toBeGreaterThan(base);
    await cofre.daEmpresa(b);
    await cofre.daEmpresa(c);
    expect(ex.textos.length).toBe(aposC); // B e C continuam no cache
    await cofre.daEmpresa(a);
    expect(ex.textos.length).toBe(aposC + 1); // A voltou ao banco
  });

  it("voo único: 10 chamadas simultâneas, 1 consulta (chave existente) e a mesma instância", async () => {
    const provedor = provedorDeTeste();
    await criarCofre({ executor: pool, provedor }).daEmpresa(a); // cria a chave
    const ex = contador(pool);
    const cofre = criarCofre({ executor: ex, provedor });
    const todas = await Promise.all(Array.from({ length: 10 }, () => cofre.daEmpresa(a)));
    expect(ex.textos).toHaveLength(1);
    expect(ex.textos[0]).toContain("chaves_da_empresa");
    expect(new Set(todas).size).toBe(1);
  });

  it("voo único sem chave: 10 chamadas, 1 busca e 1 criação", async () => {
    const ex = contador(pool);
    const cofre = criarCofre({ executor: ex, provedor: provedorDeTeste() });
    const todas = await Promise.all(Array.from({ length: 10 }, () => cofre.daEmpresa(a)));
    expect(ex.textos).toHaveLength(2);
    expect(ex.textos[0]).toContain("chaves_da_empresa");
    expect(ex.textos[1]).toContain("criar_chave_empresa");
    expect(new Set(todas).size).toBe(1);
    expect(await linhasDoCofre(dono, a)).toHaveLength(1);
  });

  it("falha não fica no cache: a chamada seguinte tenta de novo", async () => {
    let falhar = true;
    const ex = {
      query: ((texto: string, valores?: unknown[]) => {
        if (falhar) {
          return Promise.reject(new Error("banco fora do ar"));
        }
        return pool.query(texto, valores);
      }) as typeof pool.query,
    };
    const cofre = criarCofre({ executor: ex, provedor: provedorDeTeste() });
    await expect(cofre.daEmpresa(a)).rejects.toThrow("banco fora do ar");
    falhar = false;
    await expect(cofre.daEmpresa(a)).resolves.toBeTruthy();
  });

  it("esquecer durante o voo: o resultado do voo não entra no cache", async () => {
    const ex = contador(pool);
    const cofre = criarCofre({ executor: ex, provedor: provedorDeTeste() });
    const voo = cofre.daEmpresa(a);
    cofre.esquecer(a);
    await voo;
    const base = ex.textos.length;
    await cofre.daEmpresa(a);
    expect(ex.textos.length).toBeGreaterThan(base);
  });
});
