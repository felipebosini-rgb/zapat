import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { rotacionar } from "../scripts/rotacionar-chave-mestra.ts";
import { criarCofre } from "../src/db/chaves.ts";
import { type Clientes, criarClientes } from "../src/db/clientes.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import type { ProvedorChaveMestra } from "../src/seguranca/chave-mestra.ts";
import { type Ambiente, abrirAmbiente, fecharAmbiente, limparTudo } from "./ajudantes/agenda.ts";
import { criarEmpresa, urlDonoTeste } from "./ajudantes/banco.ts";
import { chaveMestraNova, linhasDoCofre, provedorDeTeste } from "./ajudantes/cofre.ts";

let amb: Ambiente;
let dono: pg.Client;

beforeAll(async () => {
  amb = await abrirAmbiente(8);
  dono = amb.dono;
});
afterAll(async () => {
  await fecharAmbiente(amb);
});
beforeEach(async () => {
  await limparTudo(amb);
});

const FONES = ["11999990001", "11999990002", "11999990003", "11999990004"] as const;

function clientesCom(provedor: ProvedorChaveMestra): Clientes {
  return criarClientes({
    comEmpresa: amb.comEmpresa,
    cofre: criarCofre({ executor: amb.pool, provedor }),
  });
}

interface Cenario {
  readonly chaveA: string;
  readonly chaveB: string;
  readonly soA: ProvedorChaveMestra;
  readonly soB: ProvedorChaveMestra;
  /** Atual = B, anterior = A: a configuração da aplicação durante a rotação. */
  readonly aMaisB: ProvedorChaveMestra;
  readonly empresas: EmpresaId[];
}

/** 3 empresas com chave e um cliente cada, tudo embrulhado pela chave A. */
async function cenarioComA(n = 3): Promise<Cenario> {
  const chaveA = chaveMestraNova();
  const chaveB = chaveMestraNova();
  const soA = provedorDeTeste(chaveA);
  const empresas: EmpresaId[] = [];
  const clientes = clientesCom(soA);
  for (let i = 0; i < n; i++) {
    const e = await criarEmpresa(dono, `Empresa ${i}`);
    empresas.push(e);
    await clientes.acharOuCriarCliente(e, amb.ator, {
      nome: `Cliente ${i}`,
      telefone: FONES[i] ?? "",
    });
  }
  return {
    chaveA,
    chaveB,
    soA,
    soB: provedorDeTeste(chaveB),
    aMaisB: provedorDeTeste(chaveB, chaveA),
    empresas,
  };
}

/** Os bytes cifrados de todos os clientes (para provar que a rotação não os toca). */
async function bytesDosClientes(empresas: readonly EmpresaId[]): Promise<string[]> {
  const saida: string[] = [];
  for (const e of empresas) {
    await dono.query("BEGIN");
    try {
      await dono.query("SELECT set_config('app.empresa_id', $1, true)", [e]);
      const { rows } = await dono.query<{ t: string }>(
        "SELECT (id::text || nome::text || telefone::text || telefone_indice::text) AS t FROM public.clientes",
      );
      saida.push(...rows.map((r) => r.t));
    } finally {
      await dono.query("ROLLBACK");
    }
  }
  return saida;
}

describe("K12. rotação da chave mestra", () => {
  it("rotação completa: todas as DEKs passam para a chave nova e os dados não mudam", async () => {
    const c = await cenarioComA();
    const dadosAntes = await bytesDosClientes(c.empresas);
    const antes = await linhasDoCofre(dono);
    expect(antes).toHaveLength(3);
    expect(new Set(antes.map((l) => l.mestra_id))).toEqual(new Set([c.soA.idAtual]));
    expect(antes.every((l) => l.recifrada_em === null)).toBe(true);

    const r = await rotacionar({ dono, provedor: c.aMaisB, lote: 2 });
    expect(r).toEqual({ rotadas: 3, restantes: 0 });

    const depois = await linhasDoCofre(dono);
    expect(new Set(depois.map((l) => l.mestra_id))).toEqual(new Set([c.soB.idAtual]));
    expect(depois.every((l) => l.recifrada_em instanceof Date)).toBe(true);
    for (const [i, l] of depois.entries()) {
      expect(l.chave_cifrada.equals(antes[i]?.chave_cifrada ?? Buffer.alloc(0))).toBe(false);
      expect(l.criada_em).toEqual(antes[i]?.criada_em);
      expect(l.versao).toBe(1);
    }
    // Os bytes de dados (clientes) não mudaram, e a chave nova lê tudo.
    expect(await bytesDosClientes(c.empresas)).toEqual(dadosAntes);
    const soB = clientesCom(c.soB);
    for (const [i, e] of c.empresas.entries()) {
      expect((await soB.clientePorTelefone(e, FONES[i] ?? ""))?.nome).toBe(`Cliente ${i}`);
    }
  });

  it("idempotente: rodar de novo não toca nas linhas", async () => {
    const c = await cenarioComA();
    await rotacionar({ dono, provedor: c.aMaisB });
    const aposPrimeira = await linhasDoCofre(dono);
    const r = await rotacionar({ dono, provedor: c.aMaisB });
    expect(r).toEqual({ rotadas: 0, restantes: 0 });
    const aposSegunda = await linhasDoCofre(dono);
    expect(aposSegunda).toEqual(aposPrimeira);
    // Só com a chave nova (sem a anterior) também é "nada a fazer".
    expect(await rotacionar({ dono, provedor: c.soB })).toEqual({ rotadas: 0, restantes: 0 });
  });

  it("cofre vazio: nada a rotacionar", async () => {
    const c = provedorDeTeste();
    expect(await rotacionar({ dono, provedor: c })).toEqual({ rotadas: 0, restantes: 0 });
  });

  it("estado parcial (A e B misturadas): a aplicação A+B lê tudo; rodar a rotação termina o serviço", async () => {
    const c = await cenarioComA(3);
    // Uma quarta empresa já nasce com a chave nova (aplicação A+B no ar durante a rotação).
    const quarta = await criarEmpresa(dono, "Empresa 3");
    await clientesCom(c.aMaisB).acharOuCriarCliente(quarta, amb.ator, {
      nome: "Cliente 3",
      telefone: FONES[3],
    });
    const todas = [...c.empresas, quarta];
    const misturado = await linhasDoCofre(dono);
    expect(misturado.filter((l) => l.mestra_id === c.soA.idAtual)).toHaveLength(3);
    expect(misturado.filter((l) => l.mestra_id === c.soB.idAtual)).toHaveLength(1);

    const aplicacao = clientesCom(c.aMaisB);
    for (const [i, e] of todas.entries()) {
      expect((await aplicacao.clientePorTelefone(e, FONES[i] ?? ""))?.nome).toBe(`Cliente ${i}`);
    }
    // Quem só tem a chave antiga lê as 3 primeiras e falha na que já é da nova.
    const soAntiga = clientesCom(c.soA);
    expect((await soAntiga.clientePorTelefone(todas[0] as EmpresaId, FONES[0]))?.nome).toBe(
      "Cliente 0",
    );
    await expect(soAntiga.clientePorTelefone(quarta, FONES[3])).rejects.toMatchObject({
      codigo: "chave_mestra_desconhecida",
    });

    const r = await rotacionar({ dono, provedor: c.aMaisB, lote: 1 });
    expect(r).toEqual({ rotadas: 3, restantes: 0 });
    // A linha que já era da chave nova não foi tocada (recifrada_em segue nulo).
    const final = await linhasDoCofre(dono, quarta);
    expect(final[0]?.recifrada_em).toBeNull();
  });

  it("interrompida no meio: o que já foi fica gravado, o resto continua legível e a próxima execução termina", async () => {
    const c = await cenarioComA(3);
    let chamadas = 0;
    const queFalha: ProvedorChaveMestra = {
      idAtual: c.aMaisB.idAtual,
      desembrulhar: (...args) => c.aMaisB.desembrulhar(...args),
      embrulhar: (...args) => {
        chamadas += 1;
        if (chamadas === 2) {
          return Promise.reject(new Error("queda simulada"));
        }
        return c.aMaisB.embrulhar(...args);
      },
    };
    await expect(rotacionar({ dono, provedor: queFalha, lote: 1 })).rejects.toThrow(
      "queda simulada",
    );
    const meio = await linhasDoCofre(dono);
    expect(meio.filter((l) => l.mestra_id === c.soB.idAtual)).toHaveLength(1);
    expect(meio.filter((l) => l.mestra_id === c.soA.idAtual)).toHaveLength(2);
    // A conexão do dono ficou limpa (sem transação aberta).
    expect((await dono.query("SELECT 1 AS ok")).rows[0]).toEqual({ ok: 1 });
    // A aplicação A+B continua lendo tudo.
    const aplicacao = clientesCom(c.aMaisB);
    for (const [i, e] of c.empresas.entries()) {
      expect((await aplicacao.clientePorTelefone(e, FONES[i] ?? ""))?.nome).toBe(`Cliente ${i}`);
    }
    expect(await rotacionar({ dono, provedor: c.aMaisB, lote: 1 })).toEqual({
      rotadas: 2,
      restantes: 0,
    });
  });

  it("cofre só com a chave A falha depois da rotação; só com B funciona", async () => {
    const c = await cenarioComA(1);
    await rotacionar({ dono, provedor: c.aMaisB });
    const empresa = c.empresas[0] as EmpresaId;
    await expect(
      criarCofre({ executor: amb.pool, provedor: c.soA }).daEmpresa(empresa),
    ).rejects.toMatchObject({ name: "ErroCifra", codigo: "chave_mestra_desconhecida" });
    await expect(
      criarCofre({ executor: amb.pool, provedor: c.soB }).daEmpresa(empresa),
    ).resolves.toBeTruthy();
  });

  it("chave desconhecida: a linha fica como está, conta em restantes e o laço termina", async () => {
    const c = await cenarioComA(3);
    const chaveC = chaveMestraNova();
    // A empresa do meio é embrulhada por uma terceira chave que o provedor não conhece.
    const desconhecida = c.empresas[1] as EmpresaId;
    await dono.query("DELETE FROM plataforma.chaves_empresa WHERE empresa_id = $1", [desconhecida]);
    await criarCofre({ executor: amb.pool, provedor: provedorDeTeste(chaveC) }).daEmpresa(
      desconhecida,
    );
    const antes = (await linhasDoCofre(dono, desconhecida))[0];

    const r = await rotacionar({ dono, provedor: c.aMaisB, lote: 1 });
    expect(r).toEqual({ rotadas: 2, restantes: 1 });
    const depois = (await linhasDoCofre(dono, desconhecida))[0];
    expect(depois).toEqual(antes);
  });

  it("autenticação falha (linha corrompida): a rotação para com erro e desfaz o lote", async () => {
    const c = await cenarioComA(2);
    const [primeira] = await linhasDoCofre(dono, c.empresas[0] as EmpresaId);
    const ruim = Buffer.from(primeira?.chave_cifrada ?? Buffer.alloc(0));
    ruim[20] = (ruim[20] ?? 0) ^ 1;
    await dono.query(
      "UPDATE plataforma.chaves_empresa SET chave_cifrada = $1 WHERE empresa_id = $2",
      [ruim, c.empresas[0]],
    );
    const erro = await rotacionar({ dono, provedor: c.aMaisB, lote: 10 }).catch((e: unknown) => e);
    expect(erro).toMatchObject({ name: "ErroCifra", codigo: "autenticacao_falhou" });
    // Nada foi gravado (o lote inteiro desfez).
    const linhas = await linhasDoCofre(dono);
    expect(new Set(linhas.map((l) => l.mestra_id))).toEqual(new Set([c.soA.idAtual]));
  });

  it("recusa lote inválido", async () => {
    const p = provedorDeTeste();
    for (const lote of [0, -1, 1.5, 10_001, Number.NaN]) {
      await expect(rotacionar({ dono, provedor: p, lote })).rejects.toThrow(RangeError);
    }
  });
});

describe("pnpm chave:rotacionar (o comando)", () => {
  interface Saida {
    codigo: number | null;
    saida: string;
    erro: string;
  }

  function rodar(env: Record<string, string>): Promise<Saida> {
    return new Promise((resolver, rejeitar) => {
      // Ambiente limpo: nada do ambiente do teste (nem CHAVE_MESTRA) vaza para o comando.
      const filho = spawn(process.execPath, ["scripts/rotacionar-chave-mestra.ts"], {
        cwd: new URL("../", import.meta.url),
        env: { PATH: process.env.PATH ?? "", ...env },
      });
      let saida = "";
      let erro = "";
      filho.stdout.on("data", (d) => {
        saida += String(d);
      });
      filho.stderr.on("data", (d) => {
        erro += String(d);
      });
      filho.on("error", rejeitar);
      filho.on("close", (codigo) => resolver({ codigo, saida, erro }));
    });
  }

  it("rotaciona, informa só contagens e não imprime chave", async () => {
    const c = await cenarioComA(2);
    const r = await rodar({
      DATABASE_URL_OWNER: urlDonoTeste(),
      CHAVE_MESTRA: c.chaveB,
      CHAVE_MESTRA_ANTERIOR: c.chaveA,
    });
    expect(r.codigo).toBe(0);
    expect(r.saida).toContain("DEKs reembrulhadas: 2. Restantes com outra chave: 0.");
    for (const segredo of [c.chaveA, c.chaveB]) {
      expect(r.saida + r.erro).not.toContain(segredo);
    }
    const linhas = await linhasDoCofre(dono);
    expect(new Set(linhas.map((l) => l.mestra_id))).toEqual(new Set([c.soB.idAtual]));
  });

  it("sem a chave anterior, avisa e sai com erro enquanto restar DEK da chave antiga", async () => {
    const c = await cenarioComA(1);
    const r = await rodar({ DATABASE_URL_OWNER: urlDonoTeste(), CHAVE_MESTRA: c.chaveB });
    expect(r.codigo).toBe(1);
    expect(r.saida).toContain("Restantes com outra chave: 1.");
    expect(r.erro).toContain("CHAVE_MESTRA_ANTERIOR");
    expect(r.saida + r.erro).not.toContain(c.chaveB);
  });

  it("chave inválida ou ausente: sai com erro citando só o nome da variável", async () => {
    const lixo = randomBytes(10).toString("base64");
    const r1 = await rodar({ DATABASE_URL_OWNER: urlDonoTeste(), CHAVE_MESTRA: lixo });
    expect(r1.codigo).toBe(1);
    expect(r1.erro).toContain("CHAVE_MESTRA");
    expect(r1.erro).not.toContain(lixo);
    const r2 = await rodar({ DATABASE_URL_OWNER: urlDonoTeste() });
    expect(r2.codigo).toBe(1);
    expect(r2.erro).toContain("CHAVE_MESTRA");
    const r3 = await rodar({ CHAVE_MESTRA: chaveMestraNova() });
    expect(r3.codigo).toBe(1);
    expect(r3.erro).toContain("DATABASE_URL_OWNER");
  });
});
