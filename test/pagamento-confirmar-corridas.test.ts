import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Cofre } from "../src/db/chaves.ts";
import {
  criarMpConexoes,
  type MpConexoes,
  type ResultadoConfirmacao,
} from "../src/db/mp-conexoes.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  type Ambiente,
  abrirAmbiente,
  abrirTransacaoApp,
  esperarBloqueioPor,
  fecharAmbiente,
  limparTudo,
  pidDe,
  semearEmpresa,
} from "./ajudantes/agenda.ts";
import {
  cofreDeTeste,
  credencialDeTeste,
  novaConta,
  recuarEspera,
  sessaoDeTeste,
} from "./ajudantes/mercado-pago-banco.ts";
import { donoQuery } from "./ajudantes/pagamento.ts";

/**
 * Corridas da conta a confirmar (B2a, PR A, etapa 5): confirmar, guardar, vencer, descartar e
 * desligar disputando as mesmas linhas, em duas ordens (ordem forçada por uma porta) e em paralelo
 * (vinte rodadas, com atraso variável). Banco de verdade; o MP não é chamado.
 *
 * Porta: uma transação do teste que segura a trava disputada. As duas operações entram na fila
 * dela na ordem escolhida. Nenhuma promessa pode rejeitar: um 40P01 ou um erro interno reprova.
 */

let a: Ambiente;
let cofre: Cofre;
let mp: MpConexoes;

beforeAll(async () => {
  a = await abrirAmbiente(16);
  cofre = cofreDeTeste(a);
  mp = criarMpConexoes({ comEmpresa: a.comEmpresa, cofre });
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

interface Pessoa {
  readonly conta: ContaId;
  readonly sessao: Buffer;
}

/** Resultado de uma operação que nunca rejeita: a corrida inteira fica visível no teste. */
type Resultado<T> =
  { readonly ok: true; readonly valor: T } | { readonly ok: false; readonly erro: unknown };

/** Valor que não pode ser nulo: o teste para se o banco devolveu outra coisa. */
function naoNulo<T>(valor: T | null | undefined): T {
  if (valor === null || valor === undefined) {
    throw new Error("valor nulo onde o teste espera um valor");
  }
  return valor;
}

/** O código do erro (sem a mensagem, que pode trazer dado do banco). */
function codigoDe(erro: unknown): string {
  const e = erro as { codigo?: unknown; code?: unknown } | null;
  if (typeof e?.codigo === "string") {
    return e.codigo;
  }
  return typeof e?.code === "string" ? e.code : "sem_codigo";
}

function seguro<T>(promessa: Promise<T>): Promise<Resultado<T>> {
  return promessa.then(
    (valor): Resultado<T> => ({ ok: true, valor }),
    (erro: unknown): Resultado<T> => ({ ok: false, erro }),
  );
}

/** O valor da operação; falha se ela rejeitou (o código aparece, a mensagem não). */
function obter<T>(r: Resultado<T>): T {
  if (!r.ok) {
    throw new Error(`a operação rejeitou (${codigoDe(r.erro)})`);
  }
  return r.valor;
}

async function pessoaNova(): Promise<Pessoa> {
  return { conta: await novaConta(a), sessao: sessaoDeTeste() };
}

/** Uma tentativa desta pessoa, já usada (a volta do MP foi lida), sem chaves. */
async function tentativaUsada(e: EmpresaId, p: Pessoa): Promise<string> {
  const { estado } = await mp.iniciarAutorizacao(e, { contaId: p.conta, sessaoHash: p.sessao });
  const consumida = await mp.consumirAutorizacao(e, {
    contaId: p.conta,
    sessaoHash: p.sessao,
    estado,
  });
  if (consumida === null) {
    throw new Error("a tentativa da preparação não foi consumida");
  }
  return estado;
}

function guardar(e: EmpresaId, p: Pessoa, estado: string, mpUsuario: string): Promise<boolean> {
  return mp.guardarAutorizada(e, {
    contaId: p.conta,
    sessaoHash: p.sessao,
    estado,
    credencial: credencialDeTeste({ mpUsuario }),
    rotulo: null,
  });
}

async function pedidoDe(e: EmpresaId, p: Pessoa): Promise<string> {
  const pendente = await mp.pendenciaDaSessao(e, { contaId: p.conta, sessaoHash: p.sessao });
  return naoNulo(pendente).pedido;
}

/** A espera desta pessoa, guardada e mostrada: devolve o pedido (o id que a tela mostraria). */
async function esperaDe(e: EmpresaId, p: Pessoa, mpUsuario: string): Promise<string> {
  const estado = await tentativaUsada(e, p);
  expect(await guardar(e, p, estado, mpUsuario)).toBe(true);
  return pedidoDe(e, p);
}

/** Uma conta ligada na empresa (a 111, por padrão), por uma pessoa qualquer. */
async function ligarConta(e: EmpresaId, mpUsuario = "111"): Promise<void> {
  await mp.ligar(e, await novaConta(a), credencialDeTeste({ mpUsuario }));
}

function confirmar(e: EmpresaId, p: Pessoa, pedido: string): Promise<ResultadoConfirmacao> {
  return mp.confirmarAutorizada(e, {
    contaId: p.conta,
    sessaoHash: p.sessao,
    pedido,
    ambiente: "producao",
  });
}

function descartar(e: EmpresaId, p: Pessoa, pedido: string): Promise<boolean> {
  return mp.descartarAutorizada(e, { contaId: p.conta, sessaoHash: p.sessao, pedido });
}

function vencer(e: EmpresaId, pedido: string): Promise<boolean> {
  return mp.vencerAutorizada(e, pedido);
}

async function contar(
  e: EmpresaId,
  depoisDeSelect: string,
  valores: unknown[] = [],
): Promise<number> {
  const rows = await donoQuery<{ n: number }>(
    a,
    `SELECT count(*)::int AS n ${depoisDeSelect}`,
    valores,
    e,
  );
  return naoNulo(rows[0]).n;
}

interface LinhaDaEspera {
  readonly desfecho: string | null;
  readonly com_chave: boolean;
}

async function linhaDe(e: EmpresaId, pedido: string): Promise<LinhaDaEspera> {
  const rows = await donoQuery<LinhaDaEspera>(
    a,
    `SELECT desfecho, acesso IS NOT NULL AS com_chave
       FROM public.mp_autorizacoes WHERE id = $1`,
    [pedido],
    e,
  );
  return naoNulo(rows[0]);
}

interface ConexaoDaEmpresa {
  readonly mp_usuario: string;
  readonly estado: string;
  readonly versao: number | null;
}

/** As conexões da empresa, com a versão da chave (nula sem chave), por conta. */
function conexoesDa(e: EmpresaId): Promise<ConexaoDaEmpresa[]> {
  return donoQuery<ConexaoDaEmpresa>(
    a,
    `SELECT m.mp_usuario, m.estado, k.versao
       FROM public.mp_conexoes m
       LEFT JOIN public.mp_chaves k ON k.empresa_id = m.empresa_id AND k.conexao_id = m.id
      WHERE m.empresa_id = $1
      ORDER BY m.mp_usuario`,
    [e],
    e,
  );
}

/**
 * A porta: abre a transação de `conta` e executa `sql` (que segura a trava). A transação fica aberta
 * até o COMMIT de quem chama.
 */
async function abrirPorta(
  e: EmpresaId,
  conta: ContaId,
  sql: string,
  valores: unknown[],
): Promise<pg.Client> {
  const porta = await abrirTransacaoApp(e, conta);
  try {
    await porta.query(sql, valores);
  } catch (erro) {
    await porta.end();
    throw erro;
  }
  return porta;
}

/**
 * Ordem forçada: a porta segura a trava; a 1ª operação entra e fica presa nela; a 2ª só entra
 * quando a 1ª já está presa (esperando a porta ou a própria 1ª). Depois, COMMIT da porta, e as duas
 * terminam. A porta sai mesmo se a fila não se formar (a falha do teste aparece, a porta não fica).
 */
async function emFila<A, B>(
  porta: pg.Client,
  primeira: () => Promise<A>,
  segunda: () => Promise<B>,
): Promise<[Resultado<A>, Resultado<B>]> {
  let p1: Promise<Resultado<A>> | undefined;
  let p2: Promise<Resultado<B>> | undefined;
  try {
    const pidPorta = await pidDe(porta);
    p1 = seguro(primeira());
    const pid1 = await esperarBloqueioPor(a.dono, pidPorta);
    p2 = seguro(segunda());
    await esperarBloqueioPor(a.dono, pid1);
  } finally {
    await porta.query("COMMIT");
    await porta.end();
    const pendentes: Promise<unknown>[] = [];
    if (p1 !== undefined) {
      pendentes.push(p1);
    }
    if (p2 !== undefined) {
      pendentes.push(p2);
    }
    await Promise.all(pendentes);
  }
  if (p1 === undefined || p2 === undefined) {
    throw new Error("a fila não se formou");
  }
  return [await p1, await p2];
}

/** Atraso desta rodada: (rodada * 7) % 20 ms, ora na 1ª operação, ora na 2ª, alternando. */
function atrasosDa(rodada: number): [number, number] {
  const atraso = (rodada * 7) % 20;
  return rodada % 2 === 0 ? [atraso, 0] : [0, atraso];
}

const dormir = (ms: number): Promise<void> =>
  new Promise((resolver) => {
    setTimeout(resolver, ms);
  });

/** As duas operações em paralelo, com o atraso da rodada. Nenhuma rejeita (vira Resultado). */
async function emParalelo<A, B>(
  rodada: number,
  primeira: () => Promise<A>,
  segunda: () => Promise<B>,
): Promise<[Resultado<A>, Resultado<B>]> {
  const [atraso1, atraso2] = atrasosDa(rodada);
  return Promise.all([
    dormir(atraso1).then(() => seguro(primeira())),
    dormir(atraso2).then(() => seguro(segunda())),
  ]);
}

/** Espera o prazo da espera acabar (consulta o banco a cada 50 ms, no máximo 10 s). */
async function esperarPrazoPassar(e: EmpresaId, pedido: string): Promise<void> {
  const fim = Date.now() + 10_000;
  while (Date.now() < fim) {
    const rows = await donoQuery<{ passou: boolean }>(
      a,
      "SELECT confirmar_ate < clock_timestamp() AS passou FROM public.mp_autorizacoes WHERE id = $1",
      [pedido],
      e,
    );
    if (naoNulo(rows[0]).passou) {
      return;
    }
    await dormir(50);
  }
  throw new Error("o prazo da espera não acabou");
}

describe("A11. confirmar, guardar, vencer e descartar na fila de uma porta (ordem forçada)", () => {
  it("A11a. confirmar 222 primeiro, guardar 333 atrás (111 ligada): ligada; 222 ligada, 111 encerrando; 333 à espera, viva", async () => {
    const e = await semearEmpresa(a);
    await ligarConta(e);
    const p = await pessoaNova();
    const pedido = await esperaDe(e, p, "222");
    const estado333 = await tentativaUsada(e, p);
    const porta = await abrirPorta(
      e,
      p.conta,
      "SELECT 1 FROM public.empresas WHERE id = $1 FOR NO KEY UPDATE",
      [e],
    );

    const [rc, rg] = await emFila(
      porta,
      () => confirmar(e, p, pedido),
      () => guardar(e, p, estado333, "333"),
    );

    expect(obter(rc)).toEqual({ tipo: "ligada", conexaoId: expect.any(String), trocou: true });
    expect(obter(rg)).toBe(true);
    expect(await conexoesDa(e)).toEqual([
      { mp_usuario: "111", estado: "encerrando", versao: 1 },
      { mp_usuario: "222", estado: "ligada", versao: 1 },
    ]);
    const viva = await mp.pendenciaDaSessao(e, { contaId: p.conta, sessaoHash: p.sessao });
    expect(naoNulo(viva).pedido).not.toBe(pedido);
  });

  it("A11b. guardar 333 primeiro, confirmar 222 atrás (111 ligada): true; confirmar expirada; 222 substituida; 111 segue ligada; 333 à espera", async () => {
    const e = await semearEmpresa(a);
    await ligarConta(e);
    const p = await pessoaNova();
    const pedido = await esperaDe(e, p, "222");
    const estado333 = await tentativaUsada(e, p);
    const porta = await abrirPorta(
      e,
      p.conta,
      "SELECT 1 FROM public.empresas WHERE id = $1 FOR NO KEY UPDATE",
      [e],
    );

    const [rg, rc] = await emFila(
      porta,
      () => guardar(e, p, estado333, "333"),
      () => confirmar(e, p, pedido),
    );

    expect(obter(rg)).toBe(true);
    expect(obter(rc)).toEqual({ tipo: "expirada" });
    expect((await linhaDe(e, pedido)).desfecho).toBe("substituida");
    expect(await conexoesDa(e)).toEqual([{ mp_usuario: "111", estado: "ligada", versao: 1 }]);
    const viva = await mp.pendenciaDaSessao(e, { contaId: p.conta, sessaoHash: p.sessao });
    expect(viva).not.toBeNull();
  });

  it("A11c. confirmar primeiro, vencer depois, com o prazo passado (960 s): expirada; vencer false; linha vencida sem chaves; 0 conexões", async () => {
    const e = await semearEmpresa(a);
    const p = await pessoaNova();
    const pedido = await esperaDe(e, p, "222");
    await recuarEspera(a, e, pedido, 960);
    const porta = await abrirPorta(
      e,
      p.conta,
      "SELECT id FROM public.mp_autorizacoes WHERE id = $1 FOR UPDATE",
      [pedido],
    );

    const [rc, rv] = await emFila(
      porta,
      () => confirmar(e, p, pedido),
      () => vencer(e, pedido),
    );

    expect(obter(rc)).toEqual({ tipo: "expirada" });
    expect(obter(rv)).toBe(false);
    expect(await linhaDe(e, pedido)).toMatchObject({ desfecho: "vencida", com_chave: false });
    expect(await contar(e, "FROM public.mp_conexoes")).toBe(0);
  });

  it("A11d. vencer primeiro, confirmar depois, com o prazo passado (960 s): vencer true; confirmar expirada; linha vencida sem chaves; 0 conexões", async () => {
    const e = await semearEmpresa(a);
    const p = await pessoaNova();
    const pedido = await esperaDe(e, p, "222");
    await recuarEspera(a, e, pedido, 960);
    const porta = await abrirPorta(
      e,
      p.conta,
      "SELECT id FROM public.mp_autorizacoes WHERE id = $1 FOR UPDATE",
      [pedido],
    );

    const [rv, rc] = await emFila(
      porta,
      () => vencer(e, pedido),
      () => confirmar(e, p, pedido),
    );

    expect(obter(rv)).toBe(true);
    expect(obter(rc)).toEqual({ tipo: "expirada" });
    expect(await linhaDe(e, pedido)).toMatchObject({ desfecho: "vencida", com_chave: false });
    expect(await contar(e, "FROM public.mp_conexoes")).toBe(0);
  });

  it("A11e. confirmar presa na porta dentro do prazo: vencer responde false na hora, sem esperar; soltar a porta: ligada; linha confirmada", async () => {
    const e = await semearEmpresa(a);
    const p = await pessoaNova();
    const pedido = await esperaDe(e, p, "222");
    const porta = await abrirPorta(
      e,
      p.conta,
      "SELECT id FROM public.mp_autorizacoes WHERE id = $1 FOR UPDATE",
      [pedido],
    );
    const pidPorta = await pidDe(porta);
    const pc = seguro(confirmar(e, p, pedido));
    let vencido: boolean | "preso" = "preso";
    try {
      await esperarBloqueioPor(a.dono, pidPorta);
      // O WHERE do prazo não casa com a linha (o prazo não passou): a espera não chega a travar.
      let relogio: ReturnType<typeof setTimeout> | undefined;
      const limite = new Promise<"preso">((resolver) => {
        relogio = setTimeout(() => resolver("preso"), 3000);
      });
      vencido = await Promise.race([vencer(e, pedido), limite]);
      clearTimeout(relogio);
    } finally {
      await porta.query("COMMIT");
      await porta.end();
    }

    expect(vencido).toBe(false);
    expect(obter(await pc)).toEqual({
      tipo: "ligada",
      conexaoId: expect.any(String),
      trocou: false,
    });
    expect((await linhaDe(e, pedido)).desfecho).toBe("confirmada");
  });

  it("A11f. porta de compartilhada na empresa (SHARE): guardar espera, porque a trava da guarda é de escrita", async () => {
    const e = await semearEmpresa(a);
    const p = await pessoaNova();
    const estado = await tentativaUsada(e, p);
    const porta = await abrirPorta(
      e,
      p.conta,
      "SELECT 1 FROM public.empresas WHERE id = $1 FOR SHARE",
      [e],
    );
    const guarda = seguro(guardar(e, p, estado, "333"));
    try {
      await esperarBloqueioPor(a.dono, await pidDe(porta));
    } finally {
      await porta.query("COMMIT");
      await porta.end();
    }

    expect(obter(await guarda)).toBe(true);
  });

  it("A12c. confirmar × confirmar, mesmo pedido, em fila: ligada e ja_confirmada; versão 1; 1 conexão", async () => {
    const e = await semearEmpresa(a);
    const p = await pessoaNova();
    const pedido = await esperaDe(e, p, "222");
    const porta = await abrirPorta(
      e,
      p.conta,
      "SELECT 1 FROM public.empresas WHERE id = $1 FOR NO KEY UPDATE",
      [e],
    );

    const [r1, r2] = await emFila(
      porta,
      () => confirmar(e, p, pedido),
      () => confirmar(e, p, pedido),
    );

    expect(obter(r1)).toEqual({ tipo: "ligada", conexaoId: expect.any(String), trocou: false });
    expect(obter(r2)).toEqual({ tipo: "ja_confirmada" });
    expect(await conexoesDa(e)).toEqual([{ mp_usuario: "222", estado: "ligada", versao: 1 }]);
  });

  it("C1a. confirmar primeiro, descartar depois, na linha da espera: ligada e false", async () => {
    const e = await semearEmpresa(a);
    const p = await pessoaNova();
    const pedido = await esperaDe(e, p, "222");
    const porta = await abrirPorta(
      e,
      p.conta,
      "SELECT id FROM public.mp_autorizacoes WHERE id = $1 FOR UPDATE",
      [pedido],
    );

    const [rc, rd] = await emFila(
      porta,
      () => confirmar(e, p, pedido),
      () => descartar(e, p, pedido),
    );

    expect(obter(rc).tipo).toBe("ligada");
    expect(obter(rd)).toBe(false);
    expect(await conexoesDa(e)).toEqual([{ mp_usuario: "222", estado: "ligada", versao: 1 }]);
  });

  it("C1b. descartar primeiro, confirmar depois: true e expirada; 0 conexões; linha descartada", async () => {
    const e = await semearEmpresa(a);
    const p = await pessoaNova();
    const pedido = await esperaDe(e, p, "222");
    const porta = await abrirPorta(
      e,
      p.conta,
      "SELECT id FROM public.mp_autorizacoes WHERE id = $1 FOR UPDATE",
      [pedido],
    );

    const [rd, rc] = await emFila(
      porta,
      () => descartar(e, p, pedido),
      () => confirmar(e, p, pedido),
    );

    expect(obter(rd)).toBe(true);
    expect(obter(rc)).toEqual({ tipo: "expirada" });
    expect(await contar(e, "FROM public.mp_conexoes")).toBe(0);
    expect(await linhaDe(e, pedido)).toMatchObject({ desfecho: "descartada", com_chave: false });
  });

  it("C1c. a porta descarta a espera e a confirmação chega logo depois: expirada, sem erro; 0 conexões; linha descartada", async () => {
    const e = await semearEmpresa(a);
    const p = await pessoaNova();
    const pedido = await esperaDe(e, p, "222");
    const porta = await abrirPorta(
      e,
      p.conta,
      "SELECT id FROM public.mp_autorizacoes WHERE id = $1 FOR UPDATE",
      [pedido],
    );
    // Descarte feito na própria porta (mesma pessoa, como descartarAutorizada): a linha muda antes do COMMIT.
    await porta.query(
      `UPDATE public.mp_autorizacoes
          SET acesso = NULL, renovacao = NULL, conta_rotulo = NULL,
              resolvida_em = clock_timestamp(), desfecho = 'descartada'
        WHERE id = $1`,
      [pedido],
    );
    const pidPorta = await pidDe(porta);
    const pc = seguro(confirmar(e, p, pedido));
    try {
      await esperarBloqueioPor(a.dono, pidPorta);
    } finally {
      await porta.query("COMMIT");
      await porta.end();
    }

    expect(obter(await pc)).toEqual({ tipo: "expirada" });
    expect(await contar(e, "FROM public.mp_conexoes")).toBe(0);
    expect(await linhaDe(e, pedido)).toMatchObject({ desfecho: "descartada", com_chave: false });
  });

  it("C2a. confirmar 222 primeiro, desligar depois (111 ligada): as duas encerrando", async () => {
    const e = await semearEmpresa(a);
    await ligarConta(e);
    const p = await pessoaNova();
    const pedido = await esperaDe(e, p, "222");
    const porta = await abrirPorta(
      e,
      p.conta,
      "SELECT 1 FROM public.empresas WHERE id = $1 FOR NO KEY UPDATE",
      [e],
    );

    const [rc, rd] = await emFila(
      porta,
      () => confirmar(e, p, pedido),
      () => mp.desligar(e, p.conta),
    );

    expect(obter(rc)).toEqual({ tipo: "ligada", conexaoId: expect.any(String), trocou: true });
    expect(obter(rd)).toBe(true);
    expect(await conexoesDa(e)).toEqual([
      { mp_usuario: "111", estado: "encerrando", versao: 1 },
      { mp_usuario: "222", estado: "encerrando", versao: 1 },
    ]);
  });

  it("C2b. desligar primeiro, confirmar 222 depois (111 ligada): 222 ligada, 111 encerrando", async () => {
    const e = await semearEmpresa(a);
    await ligarConta(e);
    const p = await pessoaNova();
    const pedido = await esperaDe(e, p, "222");
    const porta = await abrirPorta(
      e,
      p.conta,
      "SELECT 1 FROM public.empresas WHERE id = $1 FOR NO KEY UPDATE",
      [e],
    );

    const [rd, rc] = await emFila(
      porta,
      () => mp.desligar(e, p.conta),
      () => confirmar(e, p, pedido),
    );

    expect(obter(rd)).toBe(true);
    expect(obter(rc)).toEqual({ tipo: "ligada", conexaoId: expect.any(String), trocou: false });
    expect(await conexoesDa(e)).toEqual([
      { mp_usuario: "111", estado: "encerrando", versao: 1 },
      { mp_usuario: "222", estado: "ligada", versao: 1 },
    ]);
  });

  it("C3. o prazo acaba enquanto a confirmação espera a trava: expirada, sem erro; 111 segue ligada com a mesma versão; 222 não entra; a espera segue com chaves até vencer", async () => {
    const e = await semearEmpresa(a);
    await ligarConta(e);
    const p = await pessoaNova();
    const pedido = await esperaDe(e, p, "222");
    // Restam cerca de 3 s de prazo: a confirmação tem de chegar à trava antes de acabar.
    await recuarEspera(a, e, pedido, 897);
    const antes = await conexoesDa(e);
    const porta = await abrirPorta(
      e,
      p.conta,
      "SELECT id FROM public.mp_conexoes WHERE empresa_id = $1 ORDER BY id FOR UPDATE",
      [e],
    );
    const pidPorta = await pidDe(porta);
    const pc = seguro(confirmar(e, p, pedido));
    try {
      await esperarBloqueioPor(a.dono, pidPorta);
      const ainda = await donoQuery<{ ainda: boolean }>(
        a,
        "SELECT confirmar_ate > clock_timestamp() AS ainda FROM public.mp_autorizacoes WHERE id = $1",
        [pedido],
        e,
      );
      if (!naoNulo(ainda[0]).ainda) {
        throw new Error("a confirmação só chegou à trava depois do prazo");
      }
      await esperarPrazoPassar(e, pedido);
    } finally {
      await porta.query("COMMIT");
      await porta.end();
    }

    expect(obter(await pc)).toEqual({ tipo: "expirada" });
    expect(await conexoesDa(e)).toEqual(antes);
    expect(await linhaDe(e, pedido)).toMatchObject({ desfecho: null, com_chave: true });
    expect(await vencer(e, pedido)).toBe(true);
    expect(await linhaDe(e, pedido)).toMatchObject({ desfecho: "vencida", com_chave: false });
  });
});

describe("R. corridas em paralelo, vinte rodadas cada (atraso variável, empresa nova em cada rodada)", () => {
  it("R1. confirmar 222 × guardar 333, com a 111 ligada: no máximo 1 ligada; 222 ligada só se confirmada; 333 sempre com chaves; os dois desfechos saem", async () => {
    let confirmou = 0;
    let guardou = 0;
    for (let rodada = 0; rodada < 20; rodada += 1) {
      const e = await semearEmpresa(a);
      await ligarConta(e);
      const p = await pessoaNova();
      const pedido = await esperaDe(e, p, "222");
      const estado333 = await tentativaUsada(e, p);

      const [rc, rg] = await emParalelo(
        rodada,
        () => confirmar(e, p, pedido),
        () => guardar(e, p, estado333, "333"),
      );

      const c = obter(rc);
      expect(obter(rg)).toBe(true);
      const conexoes = await conexoesDa(e);
      const ligadas = conexoes.filter((x) => x.estado === "ligada");
      const ligou222 = conexoes.some((x) => x.mp_usuario === "222" && x.estado === "ligada");
      const linha = await linhaDe(e, pedido);
      expect(ligadas.length).toBeLessThanOrEqual(1);
      expect(ligou222).toBe(linha.desfecho === "confirmada");
      expect(ligou222).toBe(c.tipo === "ligada");
      expect(await contar(e, "FROM public.mp_autorizacoes WHERE acesso IS NOT NULL")).toBe(1);
      if (c.tipo === "ligada") {
        confirmou += 1;
      } else {
        expect(linha.desfecho).toBe("substituida");
        guardou += 1;
      }
    }
    expect(confirmou).toBeGreaterThan(0);
    expect(guardou).toBeGreaterThan(0);
  });

  it("R2. confirmar × confirmar, mesmo pedido: exatamente uma ligada e uma ja_confirmada; versão 1", async () => {
    for (let rodada = 0; rodada < 20; rodada += 1) {
      const e = await semearEmpresa(a);
      const p = await pessoaNova();
      const pedido = await esperaDe(e, p, "222");

      const [r1, r2] = await emParalelo(
        rodada,
        () => confirmar(e, p, pedido),
        () => confirmar(e, p, pedido),
      );

      expect([obter(r1).tipo, obter(r2).tipo].sort()).toEqual(["ja_confirmada", "ligada"]);
      expect(await conexoesDa(e)).toEqual([{ mp_usuario: "222", estado: "ligada", versao: 1 }]);
    }
  });

  it("R3. confirmar × vencer na beira do prazo (900 - resto, duas voltas): ligada com linha confirmada e 1 conexão, ou expirada com 0 conexões; passado o prazo, vencer deixa a linha sem chaves; os dois desfechos saem", async () => {
    const RESTOS = [0.002, 0.005, 0.01, 0.02, 0.04, 0.08, 0.16, 0.32, 0.64, 1];
    let ligadas = 0;
    let expiradas = 0;
    for (let rodada = 0; rodada < 20; rodada += 1) {
      const resto = naoNulo(RESTOS[rodada % RESTOS.length]);
      const e = await semearEmpresa(a);
      const p = await pessoaNova();
      const pedido = await esperaDe(e, p, "222");
      await recuarEspera(a, e, pedido, 900 - resto);

      const [rc, rv] = await emParalelo(
        rodada,
        () => confirmar(e, p, pedido),
        () => vencer(e, pedido),
      );

      const c = obter(rc);
      const v = obter(rv);
      const linha = await linhaDe(e, pedido);
      const conexoes = await contar(e, "FROM public.mp_conexoes");
      if (c.tipo === "ligada") {
        expect(v).toBe(false);
        expect(linha.desfecho).toBe("confirmada");
        expect(conexoes).toBe(1);
        ligadas += 1;
      } else {
        // Sem desfecho: o prazo acabou dentro da confirmação (tudo desfeito, a chave segue até o
        // vencer). Com desfecho: a confirmação ou o vencer viram a linha antes.
        expect(c.tipo).toBe("expirada");
        expect([null, "vencida"]).toContain(linha.desfecho);
        if (linha.desfecho === null) {
          expect(linha.com_chave).toBe(true);
          expect(v).toBe(false);
        }
        expect(conexoes).toBe(0);
        expiradas += 1;
      }
      await vencer(e, pedido);
      expect((await linhaDe(e, pedido)).com_chave).toBe(false);
    }
    expect(ligadas).toBeGreaterThan(0);
    expect(expiradas).toBeGreaterThan(0);
  });

  it("R4. dois donos guardando ao mesmo tempo, com tentativas próprias: as duas true; 1 linha com chaves; a outra substituida; nenhum 23505", async () => {
    for (let rodada = 0; rodada < 20; rodada += 1) {
      const e = await semearEmpresa(a);
      const pA = await pessoaNova();
      const pB = await pessoaNova();
      const estadoA = await tentativaUsada(e, pA);
      const estadoB = await tentativaUsada(e, pB);

      const [ra, rb] = await emParalelo(
        rodada,
        () => guardar(e, pA, estadoA, "111"),
        () => guardar(e, pB, estadoB, "222"),
      );

      expect(obter(ra)).toBe(true);
      expect(obter(rb)).toBe(true);
      expect(await contar(e, "FROM public.mp_autorizacoes WHERE acesso IS NOT NULL")).toBe(1);
      expect(await contar(e, "FROM public.mp_autorizacoes WHERE desfecho = 'substituida'")).toBe(1);
    }
  });
});
