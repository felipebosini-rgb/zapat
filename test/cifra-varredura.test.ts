import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cancelar, lerAgendamento, marcar, remarcar } from "../src/db/agenda.ts";
import { acharOuCriarCliente, clientePorTelefone } from "../src/db/clientes.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { provedorDoAmbiente } from "../src/seguranca/chave-mestra.ts";
import { bytesDaEmpresa, derivar } from "../src/seguranca/cifra.ts";
import {
  type Ambiente,
  abrirAmbiente,
  fecharAmbiente,
  limparTudo,
  semearEmpresa,
  semearProfissional,
  semearServico,
  sp,
} from "./ajudantes/agenda.ts";
import { linhasDoCofre } from "./ajudantes/cofre.ts";

/**
 * K16: varredura total. Depois de marcar, remarcar, cancelar e criar clientes em duas empresas,
 * o dono do banco (sem RLS) lê TODAS as tabelas de public, app, plataforma e teste como JSON e
 * procura, no que está gravado, qualquer marcador em claro (e em hexadecimal, base64, telefone em
 * vários formatos) e o material de chave (mestra, DEKs e chaves derivadas). Nada pode aparecer.
 */

const M = {
  nomeA: "SEGREDO-K16-NOME-A-9f31c",
  obsA: "SEGREDO-K16-OBSERVACAO-A-4b7e2",
  motivoA: "SEGREDO-K16-MOTIVO-A-81d05",
  clienteA: "SEGREDO-K16-CLIENTE-CADASTRO-A-c2a64",
  nomeB: "SEGREDO-K16-NOME-B-5e90d",
  obsB: "SEGREDO-K16-OBSERVACAO-B-a37f1",
  motivoB: "SEGREDO-K16-MOTIVO-B-0d6b8",
  clienteB: "SEGREDO-K16-CLIENTE-CADASTRO-B-71e4c",
} as const;
const TEXTOS: readonly string[] = Object.values(M);

const FONES = {
  A: { digitado: "(11) 98765-4321", e164: "+5511987654321" },
  B: { digitado: "(21) 99876-5432", e164: "+5521998765432" },
} as const;

/** Todas as formas em que o telefone poderia ter vazado. */
function formasDoTelefone(f: { digitado: string; e164: string }): string[] {
  const digitos = f.e164.slice(1);
  const nacional = digitos.slice(2);
  return [
    f.digitado,
    f.e164,
    digitos,
    nacional,
    `${nacional.slice(0, 2)} ${nacional.slice(2, 7)}-${nacional.slice(7)}`,
    `${nacional.slice(2, 7)}-${nacional.slice(7)}`,
  ];
}

/** Base64 de `bytes` em cada um dos 3 alinhamentos, sem as pontas que dependem de bytes vizinhos. */
function base64Alinhado(bytes: Buffer): string[] {
  const saida: string[] = [];
  for (let s = 0; s < 3; s++) {
    const b64 = Buffer.concat([Buffer.alloc(s), bytes])
      .toString("base64")
      .replaceAll("=", "");
    const inicio = Math.ceil((s * 8) / 6);
    const miolo = b64.slice(inicio, b64.length - 2);
    if (miolo.length >= 8) {
      saida.push(miolo);
    }
  }
  return saida;
}

/** Padrões a procurar para uma sequência de bytes (texto ou chave). */
function padroesDe(bytes: Buffer): string[] {
  const hex = bytes.toString("hex");
  return [hex, hex.toUpperCase(), ...base64Alinhado(bytes), ...base64Alinhado(bytes).map(urlSafe)];
}
const urlSafe = (b64: string): string => b64.replaceAll("+", "-").replaceAll("/", "_");

interface Padrao {
  readonly descricao: string;
  readonly valor: string;
}

function padroesDeTexto(texto: string): Padrao[] {
  return [
    { descricao: `claro: ${texto}`, valor: texto },
    ...padroesDe(Buffer.from(texto, "utf8")).map((valor) => ({
      descricao: `codificado de ${texto}`,
      valor,
    })),
  ];
}

/** Devolve os padrões encontrados em `texto` (vazio = limpo). */
function achados(texto: string, padroes: readonly Padrao[]): string[] {
  const minusculo = texto.toLowerCase();
  const saida: string[] = [];
  for (const p of padroes) {
    if (texto.includes(p.valor) || minusculo.includes(p.valor.toLowerCase())) {
      saida.push(p.descricao);
    }
  }
  return saida;
}

let amb: Ambiente;
let dono: pg.Client;

beforeAll(async () => {
  amb = await abrirAmbiente(6);
  dono = amb.dono;
});
afterAll(async () => {
  await fecharAmbiente(amb);
});
beforeEach(async () => {
  await limparTudo(amb);
});

interface Mundo {
  readonly empresa: EmpresaId;
  readonly servico: string;
  readonly profissional: string;
}

async function montar(nome: string): Promise<Mundo> {
  const empresa = await semearEmpresa(amb, { nome });
  const servico = await semearServico(amb, empresa, { nome: "Corte" });
  const profissional = await semearProfissional(amb, empresa, { nome: "Ju", servicos: [servico] });
  return { empresa, servico, profissional };
}

const AGORA = new Date("2027-01-04T15:00:00Z");

/** Marca, remarca (copiando bytes) e cancela; cria o cliente pelo telefone. */
async function usar(
  m: Mundo,
  c: { nome: string; obs: string; motivo: string; cliente: string; fone: string },
): Promise<{ confirmado: string; cancelado: string }> {
  const D = "2027-01-05";
  const dados = (hora: string) => ({
    profissionalId: m.profissional,
    servicoId: m.servico,
    inicio: sp(D, hora),
    clienteNome: c.nome,
    observacao: c.obs,
  });
  const primeiro = await marcar(m.empresa, amb.ator, dados("10:00"), { agora: AGORA });
  const segundo = await marcar(m.empresa, amb.ator, dados("14:00"), { agora: AGORA });
  if (!primeiro.ok || !segundo.ok) {
    throw new Error("marcar falhou");
  }
  const remarcado = await remarcar(
    m.empresa,
    amb.ator,
    { agendamentoId: primeiro.id, novoInicio: sp(D, "16:00") },
    { agora: AGORA },
  );
  if (!remarcado.ok) {
    throw new Error("remarcar falhou");
  }
  expect(await cancelar(m.empresa, amb.ator, segundo.id, c.motivo, { agora: AGORA })).toBe("ok");
  const cliente = await acharOuCriarCliente(m.empresa, amb.ator, {
    nome: c.cliente,
    telefone: c.fone,
  });
  expect(cliente.criado).toBe(true);
  return { confirmado: remarcado.id, cancelado: segundo.id };
}

describe("K16: varredura total do banco", () => {
  it("controle: a varredura enxerga um marcador em claro, em hexadecimal e em base64", () => {
    const padroes = padroesDeTexto(M.nomeA);
    expect(achados(`{"x":"${M.nomeA}"}`, padroes)).not.toEqual([]);
    expect(achados(`"${Buffer.from(M.nomeA, "utf8").toString("hex")}"`, padroes)).not.toEqual([]);
    for (const s of [0, 1, 2]) {
      const b64 = Buffer.concat([
        Buffer.alloc(s, 0x41),
        Buffer.from(M.nomeA, "utf8"),
        Buffer.from("xyz"),
      ]).toString("base64");
      expect(achados(`"${b64}"`, padroes), `base64 com ${s} bytes antes`).not.toEqual([]);
    }
    expect(achados('{"x":"Salão da Ju"}', padroes)).toEqual([]);
  });

  it("nada em claro nem material de chave em nenhuma tabela, e os marcadores existem decifrados", async () => {
    const a = await montar("Empresa A");
    const b = await montar("Empresa B");
    const ra = await usar(a, {
      nome: M.nomeA,
      obs: M.obsA,
      motivo: M.motivoA,
      cliente: M.clienteA,
      fone: FONES.A.digitado,
    });
    const rb = await usar(b, {
      nome: M.nomeB,
      obs: M.obsB,
      motivo: M.motivoB,
      cliente: M.clienteB,
      fone: FONES.B.digitado,
    });

    // Material de chave: chave mestra, DEKs e chaves derivadas (campo, índice cego, embrulho).
    const mestra = Buffer.from(process.env.CHAVE_MESTRA ?? "", "base64");
    expect(mestra).toHaveLength(32);
    const provedor = provedorDoAmbiente(process.env);
    const segredos: Array<{ nome: string; bytes: Buffer }> = [
      { nome: "chave mestra", bytes: mestra },
      { nome: "chave de embrulho", bytes: derivar(mestra, Buffer.alloc(0), "zapat/v1/embrulho") },
    ];
    for (const empresa of [a.empresa, b.empresa]) {
      const linhas = await linhasDoCofre(dono, empresa);
      expect(linhas, "cada empresa tem uma chave no cofre").toHaveLength(1);
      for (const l of linhas) {
        const dek = await provedor.desembrulhar(l.chave_cifrada, l.mestra_id, {
          empresaId: empresa,
          versao: l.versao,
        });
        const sal = bytesDaEmpresa(empresa);
        segredos.push(
          { nome: `DEK de ${empresa}`, bytes: dek },
          { nome: `chave de campo de ${empresa}`, bytes: derivar(dek, sal, "zapat/v1/campo") },
          {
            nome: `chave do índice cego de ${empresa}`,
            bytes: derivar(dek, sal, "zapat/v1/indice-cego"),
          },
        );
      }
    }
    const padroes: Padrao[] = [
      ...TEXTOS.flatMap(padroesDeTexto),
      ...[FONES.A, FONES.B].flatMap(formasDoTelefone).flatMap(padroesDeTexto),
      ...segredos.flatMap((s) =>
        padroesDe(s.bytes).map((valor) => ({ descricao: `material de chave: ${s.nome}`, valor })),
      ),
    ];
    // A chave mestra como o ambiente a guarda (base64 padrão) também não pode aparecer.
    padroes.push({
      descricao: "CHAVE_MESTRA do ambiente",
      valor: process.env.CHAVE_MESTRA ?? "\u0000",
    });

    // Como dono, sem RLS (NO FORCE em toda tabela), lê tudo como JSON. Tudo dentro de um BEGIN
    // que termina em ROLLBACK: nenhuma configuração sobra no banco.
    const lidas = new Map<string, number>();
    const violacoes: string[] = [];
    await dono.query("BEGIN");
    try {
      const { rows: tabelas } = await dono.query<{ esquema: string; tabela: string }>(
        `SELECT n.nspname AS esquema, c.relname AS tabela
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_%'
          ORDER BY 1, 2`,
      );
      expect(tabelas.length).toBeGreaterThan(15);
      for (const t of tabelas) {
        const { rows } = await dono.query<{ ddl: string }>(
          "SELECT format('ALTER TABLE %I.%I NO FORCE ROW LEVEL SECURITY', $1::text, $2::text) AS ddl",
          [t.esquema, t.tabela],
        );
        await dono.query(rows[0]?.ddl ?? "");
      }
      for (const t of tabelas) {
        const { rows: nomes } = await dono.query<{ q: string }>(
          "SELECT format('%I.%I', $1::text, $2::text) AS q",
          [t.esquema, t.tabela],
        );
        const q = nomes[0]?.q ?? "";
        const { rows } = await dono.query<{ j: string }>(
          `SELECT to_jsonb(t)::text AS j FROM ${q} t`,
        );
        lidas.set(`${t.esquema}.${t.tabela}`, rows.length);
        for (const linha of rows) {
          for (const x of achados(linha.j, padroes)) {
            violacoes.push(`${t.esquema}.${t.tabela}: ${x}`);
          }
        }
      }
    } finally {
      await dono.query("ROLLBACK");
    }

    // A varredura leu de verdade as tabelas que importam (não passou por estar vazia).
    expect(lidas.get("public.agendamentos")).toBe(6); // 2 marcados + 1 remarcação, por empresa
    expect(lidas.get("public.clientes")).toBe(2);
    expect(lidas.get("plataforma.chaves_empresa")).toBe(2);
    expect(lidas.get("public.auditoria") ?? 0).toBeGreaterThan(10);
    expect(lidas.get("public.empresas")).toBe(2);
    expect(lidas.get("plataforma.eventos_acesso") ?? 0).toBeGreaterThanOrEqual(2); // chave_empresa_criada

    expect(violacoes).toEqual([]);

    // E os marcadores existem de verdade, decifrados pela camada TS (a varredura não é vazia).
    const lidoA = await lerAgendamento(a.empresa, ra.confirmado);
    expect(lidoA).toMatchObject({ clienteNome: M.nomeA, observacao: M.obsA });
    expect((await lerAgendamento(a.empresa, ra.cancelado))?.motivoCancelamento).toBe(M.motivoA);
    const lidoB = await lerAgendamento(b.empresa, rb.confirmado);
    expect(lidoB).toMatchObject({ clienteNome: M.nomeB, observacao: M.obsB });
    expect((await lerAgendamento(b.empresa, rb.cancelado))?.motivoCancelamento).toBe(M.motivoB);
    expect(await clientePorTelefone(a.empresa, FONES.A.digitado)).toMatchObject({
      nome: M.clienteA,
      telefone: FONES.A.e164,
    });
    expect(await clientePorTelefone(b.empresa, FONES.B.digitado)).toMatchObject({
      nome: M.clienteB,
      telefone: FONES.B.e164,
    });
    // O cliente de uma empresa não aparece na outra.
    expect(await clientePorTelefone(b.empresa, FONES.A.digitado)).toBeNull();
  });
});
