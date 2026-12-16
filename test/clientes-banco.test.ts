import { createHash } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarCofre } from "../src/db/chaves.ts";
import { type Clientes, criarClientes, ErroCliente } from "../src/db/clientes.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  fecharAmbiente,
  limparTudo,
} from "./ajudantes/agenda.ts";
import { abrirApp, conferirPapelApp, criarEmpresa } from "./ajudantes/banco.ts";
import { provedorDeTeste } from "./ajudantes/cofre.ts";

let amb: Ambiente;
let app: pg.Client;
let clientes: Clientes;
let a: EmpresaId;
let b: EmpresaId;

const FONE = "+5511999998888";
const NOME = "Joana d'Ávila 🌸";

beforeAll(async () => {
  amb = await abrirAmbiente(10);
  app = await abrirApp();
  await conferirPapelApp(app);
  clientes = criarClientes({
    comEmpresa: amb.comEmpresa,
    cofre: criarCofre({ executor: amb.pool, provedor: provedorDeTeste() }),
  });
});
afterAll(async () => {
  await app.end();
  await fecharAmbiente(amb);
});
beforeEach(async () => {
  await limparTudo(amb);
  a = await criarEmpresa(amb.dono, "Empresa A");
  b = await criarEmpresa(amb.dono, "Empresa B");
});

interface LinhaCliente {
  id: string;
  empresa_id: string;
  nome: Buffer;
  telefone: Buffer;
  telefone_indice: Buffer;
}

async function linhasDeClientes(): Promise<LinhaCliente[]> {
  // Como dono, empresa por empresa (o dono também está sujeito à RLS).
  const todas: LinhaCliente[] = [];
  for (const e of [a, b]) {
    await amb.dono.query("BEGIN");
    try {
      await amb.dono.query("SELECT set_config('app.empresa_id', $1, true)", [e]);
      const { rows } = await amb.dono.query<LinhaCliente>(
        "SELECT id, empresa_id, nome, telefone, telefone_indice FROM public.clientes ORDER BY id",
      );
      todas.push(...rows);
    } finally {
      await amb.dono.query("ROLLBACK");
    }
  }
  return todas;
}

describe("K14. acharOuCriarCliente e o índice cego", () => {
  it("cria o cliente e lê de volta decifrado, qualquer que seja o formato do telefone", async () => {
    const r = await clientes.acharOuCriarCliente(a, amb.ator, {
      nome: NOME,
      telefone: "(11) 99999-8888",
    });
    expect(r).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), criado: true });
    for (const formato of ["11999998888", "+55 11 99999-8888", "5511999998888", FONE]) {
      expect(await clientes.clientePorTelefone(a, formato)).toEqual({
        id: r.id,
        nome: NOME,
        telefone: FONE,
      });
    }
  });

  it("formatos iguais do mesmo número dão o mesmo cliente", async () => {
    const formatos = ["(11) 99999-8888", "11999998888", "+55 11 99999-8888", "5511999998888", FONE];
    const resultados = [];
    for (const telefone of formatos) {
      resultados.push(
        await clientes.acharOuCriarCliente(a, amb.ator, { nome: "Qualquer", telefone }),
      );
    }
    expect(new Set(resultados.map((r) => r.id)).size).toBe(1);
    expect(resultados.map((r) => r.criado)).toEqual([true, false, false, false, false]);
    expect(await linhasDeClientes()).toHaveLength(1);
  });

  it("não muda o nome de um cliente que já existe", async () => {
    await clientes.acharOuCriarCliente(a, amb.ator, { nome: "Nome Original", telefone: FONE });
    const r = await clientes.acharOuCriarCliente(a, amb.ator, {
      nome: "Outro Nome",
      telefone: FONE,
    });
    expect(r.criado).toBe(false);
    expect((await clientes.clientePorTelefone(a, FONE))?.nome).toBe("Nome Original");
  });

  it("empresas diferentes: o mesmo telefone vira clientes e índices diferentes, sem vazamento", async () => {
    const ra = await clientes.acharOuCriarCliente(a, amb.ator, {
      nome: "Cliente de A",
      telefone: FONE,
    });
    const rb = await clientes.acharOuCriarCliente(b, amb.ator, {
      nome: "Cliente de B",
      telefone: FONE,
    });
    expect(ra.criado && rb.criado).toBe(true);
    expect(ra.id).not.toBe(rb.id);
    const linhas = await linhasDeClientes();
    expect(linhas).toHaveLength(2);
    const [la, lb] = [
      linhas.find((l) => l.empresa_id === a),
      linhas.find((l) => l.empresa_id === b),
    ];
    expect(la?.telefone_indice.equals(lb?.telefone_indice ?? Buffer.alloc(0))).toBe(false);
    expect((await clientes.clientePorTelefone(a, FONE))?.nome).toBe("Cliente de A");
    expect((await clientes.clientePorTelefone(b, FONE))?.nome).toBe("Cliente de B");
    // Telefone que só existe em A não aparece em B.
    await clientes.acharOuCriarCliente(a, amb.ator, { nome: "Só de A", telefone: "11988887777" });
    expect(await clientes.clientePorTelefone(b, "11988887777")).toBeNull();
  });

  it("o índice tem 32 bytes e não é um SHA-256 sem chave do telefone", async () => {
    await clientes.acharOuCriarCliente(a, amb.ator, { nome: NOME, telefone: FONE });
    const [linha] = await linhasDeClientes();
    expect(linha?.telefone_indice.length).toBe(32);
    const semChave = [
      FONE,
      FONE.slice(1),
      `telefone:v1:${FONE}`,
      `${a}${FONE}`,
      `${a}:${FONE}`,
      `telefone:v1:${FONE}${a}`,
    ].map((t) => createHash("sha256").update(t).digest());
    for (const h of semChave) {
      expect(linha?.telefone_indice.equals(h)).toBe(false);
    }
  });

  it("10 chamadas simultâneas com o mesmo telefone: 1 linha, 1 criado", async () => {
    const formatos = ["(11) 99999-8888", "11999998888", "+55 11 99999-8888", FONE, "5511999998888"];
    const rs = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        clientes.acharOuCriarCliente(a, amb.ator, {
          nome: `Concorrente ${i}`,
          telefone: formatos[i % formatos.length] as string,
        }),
      ),
    );
    expect(new Set(rs.map((r) => r.id)).size).toBe(1);
    expect(rs.filter((r) => r.criado)).toHaveLength(1);
    expect(await linhasDeClientes()).toHaveLength(1);
  });

  it("10 simultâneas com cofres novos (empresa sem chave ainda)", async () => {
    const outro = criarClientes({
      comEmpresa: amb.comEmpresa,
      cofre: criarCofre({ executor: amb.pool, provedor: provedorDeTeste() }),
    });
    const rs = await Promise.all(
      Array.from({ length: 10 }, () =>
        outro.acharOuCriarCliente(b, amb.ator, { nome: "Primeira vez", telefone: FONE }),
      ),
    );
    expect(new Set(rs.map((r) => r.id)).size).toBe(1);
    expect(rs.filter((r) => r.criado)).toHaveLength(1);
  });

  it("recusa nome ou telefone inválidos com dados_invalidos e não grava nada", async () => {
    const ruins: Array<{ nome: string; telefone: string }> = [
      { nome: "", telefone: FONE },
      { nome: "   ", telefone: FONE },
      { nome: "x".repeat(201), telefone: FONE },
      { nome: "Nome\u0000Nulo", telefone: FONE },
      { nome: "Maria", telefone: "123" },
      { nome: "Maria", telefone: "" },
      { nome: "Maria", telefone: "abc" },
      { nome: 5 as unknown as string, telefone: FONE },
    ];
    for (const entrada of ruins) {
      await expect(clientes.acharOuCriarCliente(a, amb.ator, entrada)).rejects.toMatchObject({
        name: "ErroCliente",
        codigo: "dados_invalidos",
      });
    }
    expect(await linhasDeClientes()).toHaveLength(0);
    // Nome de 200 caracteres (o máximo) e nome só com caracteres de 3 bytes cabem no CHECK.
    await expect(
      clientes.acharOuCriarCliente(a, amb.ator, { nome: "世".repeat(200), telefone: FONE }),
    ).resolves.toMatchObject({ criado: true });
  });

  it("clientePorTelefone: inexistente e texto que não é telefone dão null", async () => {
    expect(await clientes.clientePorTelefone(a, FONE)).toBeNull();
    expect(await clientes.clientePorTelefone(a, "isto não é telefone")).toBeNull();
  });

  it("nome e telefone não aparecem em claro (nem em hex nem em base64) na tabela nem na auditoria", async () => {
    await clientes.acharOuCriarCliente(a, amb.ator, { nome: NOME, telefone: "(11) 99999-8888" });
    const formas = (t: string): string[] => {
      const b = Buffer.from(t, "utf8");
      return [t, b.toString("hex"), b.toString("base64")];
    };
    const procurados = [...formas(NOME), ...formas(FONE), ...formas("11999998888"), "99999-8888"];
    const linhas = await linhasDeClientes();
    const auditoria = await amb.comEmpresa(a, async (tx) =>
      (await tx.query("SELECT to_jsonb(t)::text AS t FROM public.auditoria t")).rows.map(
        (r) => (r as { t: string }).t,
      ),
    );
    expect(auditoria.length).toBeGreaterThan(0);
    const texto = [
      ...linhas.map((l) => JSON.stringify(l)),
      ...linhas.flatMap((l) => [l.nome.toString("latin1"), l.telefone.toString("latin1")]),
      ...auditoria,
    ].join("\n");
    for (const p of procurados) {
      expect(texto, `procurando ${p.slice(0, 6)}...`).not.toContain(p);
    }
    // A auditoria registra a inserção, com o ator, e guarda o cifrado (hex).
    expect(auditoria.join("")).toContain("clientes");
  });

  it("dado adulterado no banco: dado_ilegivel, sem texto na mensagem", async () => {
    const r = await clientes.acharOuCriarCliente(a, amb.ator, { nome: NOME, telefone: FONE });
    const [antes] = await linhasDeClientes();
    const adulterado = Buffer.from(antes?.nome ?? Buffer.alloc(0));
    adulterado[adulterado.length - 1] = (adulterado[adulterado.length - 1] ?? 0) ^ 1;
    await comoDonoAtor(amb.dono, a, amb.ator, (c) =>
      c.query("UPDATE public.clientes SET nome = $1 WHERE id = $2", [adulterado, r.id]),
    );
    const erro = await clientes.clientePorTelefone(a, FONE).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroCliente);
    expect((erro as ErroCliente).codigo).toBe("dado_ilegivel");
    expect((erro as Error).message).not.toContain("Joana");
    expect((erro as Error).message).not.toContain("99999");
  });
});

describe("K15. a tabela clientes no banco", () => {
  async function inserirComoApp(
    empresa: EmpresaId,
    valores: { nome: Buffer; telefone: Buffer; indice: Buffer },
    ator = true,
  ): Promise<void> {
    await amb.comEmpresa(
      empresa,
      (tx) =>
        tx.query(
          "INSERT INTO public.clientes (empresa_id, nome, telefone, telefone_indice) VALUES ($1, $2, $3, $4)",
          [empresa, valores.nome, valores.telefone, valores.indice],
        ),
      ator ? { atorId: amb.ator } : {},
    );
  }

  const cifrado = (tamanho: number, primeiro = 0x01): Buffer =>
    Buffer.concat([Buffer.from([primeiro]), Buffer.alloc(tamanho - 1, 7)]);
  const valido = () => ({ nome: cifrado(40), telefone: cifrado(50), indice: Buffer.alloc(32, 9) });

  it("isolamento: cada empresa vê só os seus; sem contexto, nada", async () => {
    await clientes.acharOuCriarCliente(a, amb.ator, { nome: "De A", telefone: FONE });
    await clientes.acharOuCriarCliente(b, amb.ator, { nome: "De B", telefone: "11988887777" });
    for (const [e, esperado] of [
      [a, 1],
      [b, 1],
    ] as const) {
      const n = await amb.comEmpresa(e, async (tx) =>
        Number((await tx.query("SELECT count(*) AS n FROM public.clientes")).rows[0]?.n),
      );
      expect(n).toBe(esperado);
    }
    expect((await app.query("SELECT * FROM public.clientes")).rowCount).toBe(0);
    // Gravar com a empresa de outra: a RLS recusa.
    await expect(
      amb.comEmpresa(
        a,
        (tx) =>
          tx.query(
            "INSERT INTO public.clientes (empresa_id, nome, telefone, telefone_indice) VALUES ($1, $2, $3, $4)",
            [b, cifrado(40), cifrado(50), Buffer.alloc(32, 1)],
          ),
        { atorId: amb.ator },
      ),
    ).rejects.toMatchObject({ code: "42501" });
    expect(await linhasDeClientes()).toHaveLength(2);
  });

  it("sem DELETE, UPDATE nem TRUNCATE para zapat_app", async () => {
    const r = await clientes.acharOuCriarCliente(a, amb.ator, { nome: "De A", telefone: FONE });
    await expect(
      amb.comEmpresa(a, (tx) => tx.query("DELETE FROM public.clientes WHERE id = $1", [r.id]), {
        atorId: amb.ator,
      }),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      amb.comEmpresa(
        a,
        (tx) => tx.query("UPDATE public.clientes SET nome = $1 WHERE id = $2", [cifrado(40), r.id]),
        { atorId: amb.ator },
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(app.query("TRUNCATE public.clientes")).rejects.toMatchObject({ code: "42501" });
    expect(await linhasDeClientes()).toHaveLength(1);
  });

  it("ator obrigatório: INSERT sem atorId falha com ator_obrigatorio (42501), até para o dono", async () => {
    await expect(inserirComoApp(a, valido(), false)).rejects.toMatchObject({
      code: "42501",
      message: expect.stringContaining("ator_obrigatorio"),
    });
    await amb.dono.query("BEGIN");
    try {
      await amb.dono.query("SELECT set_config('app.empresa_id', $1, true)", [a]);
      const v = valido();
      await expect(
        amb.dono.query(
          "INSERT INTO public.clientes (empresa_id, nome, telefone, telefone_indice) VALUES ($1, $2, $3, $4)",
          [a, v.nome, v.telefone, v.indice],
        ),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await amb.dono.query("ROLLBACK");
    }
    expect(await linhasDeClientes()).toHaveLength(0);
    // Com ator, a mesma linha entra (a linha de teste é válida).
    await inserirComoApp(a, valido());
    expect(await linhasDeClientes()).toHaveLength(1);
  });

  it("o CHECK recusa texto em claro, formato errado, tamanhos fora do limite e índice de outro tamanho", async () => {
    const claro = Buffer.from("Maria da Silva Sauro Pereira de Albuquerque Santos", "utf8");
    expect(claro.length).toBeGreaterThan(34);
    const casos: Array<[string, ReturnType<typeof valido>, string]> = [
      ["nome em claro curto", { ...valido(), nome: Buffer.from("Maria") }, "clientes_nome_cifrado"],
      ["nome em claro longo", { ...valido(), nome: claro }, "clientes_nome_cifrado"],
      ["nome com 33 bytes", { ...valido(), nome: cifrado(33) }, "clientes_nome_cifrado"],
      ["nome com 634 bytes", { ...valido(), nome: cifrado(634) }, "clientes_nome_cifrado"],
      ["nome sem 0x01", { ...valido(), nome: cifrado(40, 0x02) }, "clientes_nome_cifrado"],
      [
        "telefone em claro",
        { ...valido(), telefone: Buffer.from("+5511999998888") },
        "clientes_telefone_cifrado",
      ],
      ["telefone em claro longo", { ...valido(), telefone: claro }, "clientes_telefone_cifrado"],
      [
        "telefone com 82 bytes",
        { ...valido(), telefone: cifrado(82) },
        "clientes_telefone_cifrado",
      ],
      [
        "telefone sem 0x01",
        { ...valido(), telefone: cifrado(50, 0x00) },
        "clientes_telefone_cifrado",
      ],
      [
        "índice com 31 bytes",
        { ...valido(), indice: Buffer.alloc(31) },
        "clientes_telefone_indice_32",
      ],
      [
        "índice com 33 bytes",
        { ...valido(), indice: Buffer.alloc(33) },
        "clientes_telefone_indice_32",
      ],
    ];
    for (const [rotulo, v, restricao] of casos) {
      await expect(inserirComoApp(a, v), rotulo).rejects.toMatchObject({
        code: "23514",
        constraint: restricao,
      });
    }
    // Limites exatos passam: nome de 34 e de 633 bytes, telefone de 34 e de 81.
    await inserirComoApp(a, {
      nome: cifrado(34),
      telefone: cifrado(34),
      indice: Buffer.alloc(32, 1),
    });
    await inserirComoApp(a, {
      nome: cifrado(633),
      telefone: cifrado(81),
      indice: Buffer.alloc(32, 2),
    });
    expect(await linhasDeClientes()).toHaveLength(2);
  });

  it("o mesmo índice na mesma empresa é recusado; em outra empresa, aceito", async () => {
    await inserirComoApp(a, valido());
    await expect(inserirComoApp(a, valido())).rejects.toMatchObject({
      code: "23505",
      constraint: "clientes_telefone_indice_key",
    });
    await inserirComoApp(b, valido());
    expect(await linhasDeClientes()).toHaveLength(2);
  });

  it("a RLS está ligada e forçada, e a tabela tem os dois triggers", async () => {
    const { rows } = await amb.dono.query<{ rls: boolean; forca: boolean; triggers: string[] }>(
      `SELECT c.relrowsecurity AS rls, c.relforcerowsecurity AS forca,
              array(SELECT tgname::text FROM pg_trigger WHERE tgrelid = c.oid AND NOT tgisinternal
                     ORDER BY 1) AS triggers
         FROM pg_class c WHERE c.oid = 'public.clientes'::regclass`,
    );
    expect(rows[0]).toEqual({
      rls: true,
      forca: true,
      triggers: ["clientes_0_exigir_ator", "clientes_auditoria"],
    });
  });
});
