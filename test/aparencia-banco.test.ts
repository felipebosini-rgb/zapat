import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { lerTema, salvarTema } from "../src/db/aparencia.ts";
import { criarComEmpresa } from "../src/db/com-empresa.ts";
import { type CorHex, lerCor, TEMA_PADRAO } from "../src/dominio/aparencia.ts";
import { type ContaId, parseContaId } from "../src/dominio/conta-id.ts";
import { type EmpresaId, parseEmpresaId } from "../src/dominio/empresa-id.ts";
import {
  type Ambiente,
  abrirAmbiente,
  contaComSenha,
  fecharAmbiente,
  limparBanco,
} from "./ajudantes/acesso.ts";
import { comoDono, criarEmpresa } from "./ajudantes/banco.ts";

// A1 (PR A): migração 20270101000001_aparencia, leitura e gravação do tema, e isolamento (R2).
let a: Ambiente;
let com: ReturnType<typeof criarComEmpresa>;
let empA: EmpresaId;
let empB: EmpresaId;
let contaA: ContaId;

const cor = (v: string): CorHex => {
  const l = lerCor(v);
  if (l === null) throw new Error(`cor de teste inválida: ${v}`);
  return l;
};

beforeAll(async () => {
  a = await abrirAmbiente();
  com = criarComEmpresa(a.pool);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparBanco(a);
  empA = await criarEmpresa(a.dono, "Salão da Ju");
  empB = await criarEmpresa(a.dono, "Oficina do Beto");
  contaA = parseContaId(
    await contaComSenha(a.dono, { email: "dono@a.test", empresaId: empA, papel: "dono" }),
  );
  await contaComSenha(a.dono, { email: "dono@b.test", empresaId: empB, papel: "dono" });
});

async function linhaDaEmpresa(id: EmpresaId): Promise<{ estilo: string; cor: string | null }> {
  return comoDono(a.dono, id, async (c) => {
    const { rows } = await c.query<{ estilo: string; cor: string | null }>(
      "SELECT estilo, cor_principal AS cor FROM public.empresas WHERE id = $1",
      [id],
    );
    const linha = rows[0];
    if (linha === undefined) throw new Error("empresa sumiu");
    return linha;
  });
}

describe("A1.7 migração: padrão e restrições", () => {
  it("empresa nova começa no Firme sem cor (o visual de hoje)", async () => {
    expect(await linhaDaEmpresa(empA)).toEqual({ estilo: "firme", cor: null });
    expect(await lerTema(empA)).toEqual(TEMA_PADRAO);
  });

  it("estilo fora da lista é recusado pelo banco", async () => {
    await expect(
      comoDono(a.dono, empA, (c) =>
        c.query("UPDATE public.empresas SET estilo = 'outro' WHERE id = $1", [empA]),
      ),
    ).rejects.toThrow(/empresas_estilo_valido/);
  });

  it.each(["#FFD400", "#fff", "red", "#ffd400;}"])(
    "cor_principal %j é recusada pelo banco",
    async (valor) => {
      await expect(
        comoDono(a.dono, empA, (c) =>
          c.query("UPDATE public.empresas SET cor_principal = $1 WHERE id = $2", [valor, empA]),
        ),
      ).rejects.toThrow(/empresas_cor_principal_valida/);
    },
  );
});

describe("A1.8 leitura e gravação pela aplicação (zapat_app)", () => {
  it("grava estilo e cor e lê de volta", async () => {
    expect(await salvarTema(empA, contaA, { estilo: "delicado", cor: cor("#ffd400") })).toBe("ok");
    expect(await lerTema(empA)).toEqual({ estilo: "delicado", cor: "#ffd400" });
    expect(await linhaDaEmpresa(empA)).toEqual({ estilo: "delicado", cor: "#ffd400" });
  });

  it("Delicado sem cor grava cor nula (a cor padrão do estilo vem depois, na derivação)", async () => {
    await salvarTema(empA, contaA, { estilo: "delicado", cor: null });
    expect(await lerTema(empA)).toEqual({ estilo: "delicado", cor: null });
  });

  it("voltar ao padrão grava Firme sem cor", async () => {
    await salvarTema(empA, contaA, { estilo: "delicado", cor: cor("#1565c0") });
    await salvarTema(empA, contaA, TEMA_PADRAO);
    expect(await linhaDaEmpresa(empA)).toEqual({ estilo: "firme", cor: null });
  });

  it("empresa que não existe: lerTema dá null e salvarTema dá 'inexistente'", async () => {
    const fantasma = parseEmpresaId(randomUUID());
    expect(await lerTema(fantasma)).toBeNull();
    expect(await salvarTema(fantasma, contaA, TEMA_PADRAO)).toBe("inexistente");
  });

  it("a gravação aparece na auditoria, com o ator e as duas colunas novas", async () => {
    await salvarTema(empA, contaA, { estilo: "delicado", cor: cor("#ffd400") });
    const linhas = await comoDono(a.dono, empA, async (c) => {
      const { rows } = await c.query<{ ator: string | null; depois: Record<string, unknown> }>(
        `SELECT ator_id AS ator, depois FROM public.auditoria
          WHERE tabela = 'empresas' AND acao = 'alterar' AND depois ? 'estilo'
          ORDER BY criado_em DESC LIMIT 1`,
      );
      return rows;
    });
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.ator).toBe(contaA);
    expect(linhas[0]?.depois).toMatchObject({ estilo: "delicado", cor_principal: "#ffd400" });
  });
});

describe("A1.9 isolamento entre empresas (R2)", () => {
  it("a empresa A não altera a aparência da empresa B, nem pela aplicação", async () => {
    const linhas = await com(empA, (tx) =>
      tx.query(
        "UPDATE public.empresas SET estilo = 'delicado', cor_principal = '#ffd400' WHERE id = $1",
        [empB],
      ),
    );
    expect(linhas.rowCount).toBe(0);
    expect(await linhaDaEmpresa(empB)).toEqual({ estilo: "firme", cor: null });
  });

  it("a leitura de A nunca devolve o tema de B", async () => {
    await salvarTema(empB, contaA, { estilo: "delicado", cor: cor("#1565c0") });
    expect(await lerTema(empA)).toEqual(TEMA_PADRAO);
  });
});
