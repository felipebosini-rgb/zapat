import { randomBytes, randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Cofre } from "../src/db/chaves.ts";
import type { ComEmpresa, OpcoesComEmpresa, Transacao } from "../src/db/com-empresa.ts";
import { type CredencialMp, criarMpConexoes, type MpConexoes } from "../src/db/mp-conexoes.ts";
import { ErroPagamentos } from "../src/db/pagamentos.ts";
import type { ConteudoContaMp } from "../src/dominio/avisos-pagamento.ts";
import { type ContaId, parseContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  type Ambiente,
  abrirAmbiente,
  abrirTransacaoApp,
  comoDonoAtor,
  erroDe,
  esperarBloqueioPor,
  fecharAmbiente,
  limparTudo,
  pidDe,
} from "./ajudantes/agenda.ts";
import { criarConta } from "./ajudantes/banco.ts";
import {
  cofreDeTeste,
  credencialDeTeste,
  novaConta,
  recuarEspera,
  sessaoDeTeste,
} from "./ajudantes/mercado-pago-banco.ts";
import { donoQuery, ligarConexao, mundoPagamento } from "./ajudantes/pagamento.ts";

/**
 * Avisos de conta do Mercado Pago no banco (B2a, PR C, etapa 1): o que entra na fila `avisos_email`
 * em cada mudança da conta, a chave que impede o aviso repetido, a corrida com o envio, a
 * separação entre empresas e `contaParaAviso`. Banco de verdade; o MP não é chamado.
 */

let a: Ambiente;
let cofre: Cofre;
let mp: MpConexoes;

beforeAll(async () => {
  a = await abrirAmbiente();
  cofre = cofreDeTeste(a);
  mp = criarMpConexoes({ comEmpresa: a.comEmpresa, cofre });
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

interface Aviso {
  readonly id: string;
  readonly conta_id: string;
  readonly estado: string;
  readonly tentativas: number;
  readonly chave: string;
  readonly conteudo: ConteudoContaMp;
}

function naoNulo<T>(valor: T | null | undefined): T {
  if (valor === null || valor === undefined) {
    throw new Error("valor nulo onde o teste espera um valor");
  }
  return valor;
}

/** Uma empresa de teste sem conta do MP ligada (o teste liga como quiser). */
async function novaEmpresa(): Promise<EmpresaId> {
  return (await mundoPagamento(a, { conexao: false })).empresa;
}

/** Um dono (ou funcionário) da empresa, com nome próprio: o aviso mostra quem fez a mudança. */
async function criarDono(
  empresa: EmpresaId,
  nome: string,
  o: { ativo?: boolean; papel?: "dono" | "funcionario" } = {},
): Promise<ContaId> {
  const email = `${nome.toLowerCase().replace(/[^a-z]/g, "")}-${randomBytes(4).toString("hex")}@teste.local`;
  const id = await criarConta(a.dono, {
    email,
    nome,
    papel: o.papel ?? "dono",
    empresaId: empresa,
    ativo: o.ativo ?? true,
  });
  return parseContaId(id);
}

/** Uma tentativa desta pessoa e sessão, usada e ainda sem chaves (a volta do MP já foi lida). */
async function tentativaUsada(empresa: EmpresaId, conta: ContaId, sessao: Buffer): Promise<string> {
  const { estado } = await mp.iniciarAutorizacao(empresa, { contaId: conta, sessaoHash: sessao });
  const consumida = await mp.consumirAutorizacao(empresa, {
    contaId: conta,
    sessaoHash: sessao,
    estado,
  });
  expect(consumida).not.toBeNull();
  return estado;
}

/** Guarda a conta do MP à espera e devolve o pedido que a tela mostraria. */
async function autorizar(
  empresa: EmpresaId,
  o: { conta: ContaId; sessao: Buffer; mpUsuario?: string; rotulo?: string | null },
): Promise<{ readonly pedido: string; readonly credencial: CredencialMp }> {
  const estado = await tentativaUsada(empresa, o.conta, o.sessao);
  const credencial = credencialDeTeste({ mpUsuario: o.mpUsuario ?? "222", ambiente: "producao" });
  const guardada = await mp.guardarAutorizada(empresa, {
    contaId: o.conta,
    sessaoHash: o.sessao,
    estado,
    credencial,
    rotulo: o.rotulo ?? null,
  });
  expect(guardada).toBe(true);
  const pendencia = await mp.pendenciaDaSessao(empresa, {
    contaId: o.conta,
    sessaoHash: o.sessao,
  });
  return { pedido: naoNulo(pendencia).pedido, credencial };
}

/** Liga (ou troca, ou religa) a conta: autoriza e confirma, como a pessoa faz na tela. */
async function ligar(
  empresa: EmpresaId,
  conta: ContaId,
  o: { mpUsuario?: string; rotulo?: string | null; sessao?: Buffer } = {},
): Promise<{
  readonly conexaoId: string;
  readonly trocou: boolean;
  readonly pedido: string;
  readonly credencial: CredencialMp;
  readonly sessao: Buffer;
}> {
  const sessao = o.sessao ?? sessaoDeTeste();
  const aut = await autorizar(empresa, {
    conta,
    sessao,
    ...(o.mpUsuario === undefined ? {} : { mpUsuario: o.mpUsuario }),
    ...(o.rotulo === undefined ? {} : { rotulo: o.rotulo }),
  });
  const r = await mp.confirmarAutorizada(empresa, {
    contaId: conta,
    sessaoHash: sessao,
    pedido: aut.pedido,
    ambiente: "producao",
  });
  if (r.tipo !== "ligada") {
    throw new Error(`a confirmação devolveu ${r.tipo}`);
  }
  return {
    conexaoId: r.conexaoId,
    trocou: r.trocou,
    pedido: aut.pedido,
    credencial: aut.credencial,
    sessao,
  };
}

/** A versão atual da chave da conexão (o que a tarefa do laço lê). */
async function versaoDe(empresa: EmpresaId, conexao: string): Promise<number> {
  return naoNulo(await mp.chave(empresa, conexao)).versao;
}

/** Uma renovação recusada pelo MP: reserva e registra a falha como o laço faz. */
async function recusar(empresa: EmpresaId, conexao: string): Promise<void> {
  const versao = await versaoDe(empresa, conexao);
  const r = await mp.reservarRenovacao(empresa, conexao, versao);
  if (r.tipo !== "reservada") {
    throw new Error(`a reserva devolveu ${r.tipo}`);
  }
  expect(
    await mp.falhaRenovacao(empresa, conexao, { versao: r.versao, reserva: r.reserva }, "recusada"),
  ).toBe(true);
}

async function avisosDe(empresa: EmpresaId): Promise<Aviso[]> {
  return donoQuery<Aviso>(
    a,
    `SELECT id, conta_id, estado, tentativas, chave, conteudo
       FROM public.avisos_email
      WHERE tipo = 'pagamento'
      ORDER BY chave, conta_id`,
    [],
    empresa,
  );
}

function porEvento(avisos: Aviso[], evento: ConteudoContaMp["evento"]): Aviso[] {
  return avisos.filter((x) => x.conteudo.evento === evento);
}

function donosDosAvisos(avisos: Aviso[]): Set<string> {
  return new Set(avisos.map((x) => x.conta_id));
}

/**
 * Um comando do app (zapat_app) na empresa. A fila de envio ainda não trata o tipo `pagamento` (etapa
 * 2): por isso a reserva e o registro de enviado são feitos aqui, com o mesmo efeito na linha.
 */
async function fazerComoApp(empresa: EmpresaId, sql: string, valores: unknown[]): Promise<void> {
  await a.comEmpresa(empresa, (tx) => tx.query(sql, valores), { atorId: a.ator });
}

/** O envio de um aviso: a reserva da fila (tentativa +1) e o registro de enviado. */
function enviadoPelaFila(empresa: EmpresaId, where: string, valores: unknown[]): Promise<void> {
  return fazerComoApp(
    empresa,
    `UPDATE public.avisos_email
        SET tentativas = tentativas + 1, estado = 'enviado', enviado_em = clock_timestamp()
      WHERE tipo = 'pagamento' AND ${where}`,
    valores,
  );
}

/** Como o dono, com o gatilho de transição de `mp_conexoes` desligado: grava o nome ilegível. */
async function corromperRotuloDaConexao(empresa: EmpresaId, conexaoId: string): Promise<void> {
  await comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    await c.query("ALTER TABLE public.mp_conexoes DISABLE TRIGGER mp_conexoes_1_transicao");
    await c.query("UPDATE public.mp_conexoes SET rotulo = $3 WHERE empresa_id = $1 AND id = $2", [
      empresa,
      conexaoId,
      Buffer.concat([Buffer.from([0x01]), randomBytes(40)]),
    ]);
    await c.query("ALTER TABLE public.mp_conexoes ENABLE TRIGGER mp_conexoes_1_transicao");
  });
}

/** O mesmo `comEmpresa`, mas o INSERT do aviso de pagamento falha no meio da transação. */
const comFalhaNoAviso: ComEmpresa = <T>(
  empresa: EmpresaId,
  fn: (tx: Transacao) => Promise<T>,
  opcoes?: OpcoesComEmpresa,
): Promise<T> =>
  a.comEmpresa(
    empresa,
    (tx) =>
      fn({
        query: <L extends pg.QueryResultRow = pg.QueryResultRow>(
          texto: string,
          valores?: readonly unknown[],
        ) => {
          if (texto.includes("INSERT INTO public.avisos_email") && texto.includes("'pagamento'")) {
            return Promise.reject(new Error("falha forçada no aviso"));
          }
          return tx.query<L>(texto, valores);
        },
      }),
    opcoes,
  );

describe("C. o que entra na fila em cada mudança da conta", () => {
  it("C1. ligar com 2 donos ativos, 1 inativo e 1 funcionário: 2 avisos 'ligada', pendentes", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    const d2 = await criarDono(empresa, "Bruno Dono");
    await criarDono(empresa, "Carla Inativa", { ativo: false });
    await criarDono(empresa, "Dani Func", { papel: "funcionario" });

    const l = await ligar(empresa, d1, { mpUsuario: "222" });
    const avisos = await avisosDe(empresa);

    expect(avisos).toHaveLength(2);
    expect(donosDosAvisos(avisos)).toEqual(new Set([d1, d2]));
    for (const aviso of avisos) {
      expect(aviso).toMatchObject({ estado: "pendente", tentativas: 0 });
      expect(aviso.chave).toBe(`ligada:${l.conexaoId}:${l.pedido}`);
      expect(aviso.conteudo).toEqual({
        evento: "ligada",
        conexaoId: l.conexaoId,
        contaNumero: "222",
        autorNome: "Ana Dona",
      });
    }
  });

  it("C2. trocar 222 por 333: 'trocada' com a conta anterior", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    await ligar(empresa, d1, { mpUsuario: "222" });
    const nova = await ligar(empresa, d1, { mpUsuario: "333" });

    const trocadas = porEvento(await avisosDe(empresa), "trocada");
    expect(trocadas).toHaveLength(2);
    for (const aviso of trocadas) {
      expect(aviso.conteudo).toEqual({
        evento: "trocada",
        conexaoId: nova.conexaoId,
        contaNumero: "333",
        autorNome: "Ana Dona",
        contaAnterior: "222",
      });
      expect(aviso.chave).toBe(`trocada:${nova.conexaoId}:${nova.pedido}`);
    }
  });

  it("C2b. a 222 está sem acesso e a pessoa liga a 333: 'trocada', com contaAnterior 222", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    const velha = await ligar(empresa, d1, { mpUsuario: "222" });
    await mp.marcarSemAcesso(empresa, velha.conexaoId, await versaoDe(empresa, velha.conexaoId));
    await ligar(empresa, d1, { mpUsuario: "333" });

    const trocadas = porEvento(await avisosDe(empresa), "trocada");
    expect(trocadas).toHaveLength(1);
    expect(trocadas[0]?.conteudo).toMatchObject({ contaNumero: "333", contaAnterior: "222" });
  });

  it("C2c. religar a mesma 222 já ligada: 'ligada' (não 'trocada'), com aviso novo e outro pedido", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    const primeira = await ligar(empresa, d1, { mpUsuario: "222" });
    const segunda = await ligar(empresa, d1, { mpUsuario: "222" });

    expect(segunda.trocou).toBe(false);
    const avisos = await avisosDe(empresa);
    expect(porEvento(avisos, "trocada")).toHaveLength(0);
    const ligadas = porEvento(avisos, "ligada");
    expect(ligadas).toHaveLength(4);
    expect(new Set(ligadas.map((x) => x.chave))).toEqual(
      new Set([
        `ligada:${primeira.conexaoId}:${primeira.pedido}`,
        `ligada:${segunda.conexaoId}:${segunda.pedido}`,
      ]),
    );
  });

  it("C3. desligar; desligar de novo: 1 'desligada' por dono; o segundo não grava", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    const l = await ligar(empresa, d1, { mpUsuario: "222" });

    expect(await mp.desligar(empresa, d1)).toBe(true);
    expect(await mp.desligar(empresa, d1)).toBe(false);

    const desligadas = porEvento(await avisosDe(empresa), "desligada");
    expect(desligadas).toHaveLength(2);
    const versao = await versaoDe(empresa, l.conexaoId);
    for (const aviso of desligadas) {
      expect(aviso.chave).toBe(`desligada:${l.conexaoId}:${versao}`);
      expect(aviso.conteudo).toEqual({
        evento: "desligada",
        conexaoId: l.conexaoId,
        contaNumero: "222",
        autorNome: "Ana Dona",
      });
    }
  });

  it("C3b. desligar, religar a mesma, desligar: 2 avisos 'desligada' por dono (versões diferentes)", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    await ligar(empresa, d1, { mpUsuario: "222" });
    await mp.desligar(empresa, d1);
    await ligar(empresa, d1, { mpUsuario: "222" });
    await mp.desligar(empresa, d1);

    // A chave leva a versão: duas desligadas, uma por versão; cada uma vale para os 2 donos.
    const desligadas = porEvento(await avisosDe(empresa), "desligada");
    expect(desligadas).toHaveLength(4);
    expect(new Set(desligadas.map((x) => x.chave)).size).toBe(2);
    expect(donosDosAvisos(desligadas).size).toBe(2);
    for (const conta of donosDosAvisos(desligadas)) {
      expect(desligadas.filter((x) => x.conta_id === conta)).toHaveLength(2);
    }
  });

  it("C3c. desligar conexão sem linha em mp_chaves: a chave termina em ':0'", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    const conexao = await ligarConexao(a, empresa, { mpUsuario: "222" });

    expect(await mp.desligar(empresa, d1)).toBe(true);

    const desligadas = porEvento(await avisosDe(empresa), "desligada");
    expect(desligadas.length).toBeGreaterThan(0);
    for (const aviso of desligadas) {
      expect(aviso.chave).toBe(`desligada:${conexao}:0`);
    }
  });

  it("C4. reservar e recusar 3 vezes com a mesma versão: 1 aviso 'problema' por dono, chave '-r'", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    const l = await ligar(empresa, d1, { mpUsuario: "222" });
    const versao = await versaoDe(empresa, l.conexaoId);

    await recusar(empresa, l.conexaoId);
    await recusar(empresa, l.conexaoId);
    await recusar(empresa, l.conexaoId);

    const problemas = porEvento(await avisosDe(empresa), "problema");
    expect(problemas).toHaveLength(2);
    for (const aviso of problemas) {
      expect(aviso.chave).toBe(`problema:${l.conexaoId}:${versao}-r`);
      expect(aviso.conteudo).toEqual({
        evento: "problema",
        conexaoId: l.conexaoId,
        contaNumero: "222",
      });
    }
  });

  it("C4b. falha passageira e reserva que não é a gravada: nenhum aviso", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    const l = await ligar(empresa, d1, { mpUsuario: "222" });
    const versao = await versaoDe(empresa, l.conexaoId);
    const r = await mp.reservarRenovacao(empresa, l.conexaoId, versao);
    if (r.tipo !== "reservada") {
      throw new Error(`a reserva devolveu ${r.tipo}`);
    }

    expect(
      await mp.falhaRenovacao(
        empresa,
        l.conexaoId,
        { versao: r.versao, reserva: r.reserva },
        "passageira",
      ),
    ).toBe(true);
    expect(
      await mp.falhaRenovacao(
        empresa,
        l.conexaoId,
        { versao: r.versao, reserva: "2000-01-01 00:00:00+00" },
        "recusada",
      ),
    ).toBe(false);

    expect(porEvento(await avisosDe(empresa), "problema")).toHaveLength(0);
  });

  it("C5. recusa e perda de acesso em seguida, 2 donos: só os 2 avisos '-r'", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    const l = await ligar(empresa, d1, { mpUsuario: "222" });
    await recusar(empresa, l.conexaoId);
    await mp.marcarSemAcesso(empresa, l.conexaoId, await versaoDe(empresa, l.conexaoId));

    const problemas = porEvento(await avisosDe(empresa), "problema");
    expect(problemas).toHaveLength(2);
    expect(problemas.every((x) => x.chave.endsWith("-r"))).toBe(true);
  });

  it("C6. recusa; avisos já enviados; perda de acesso: 2 avisos novos '-s'", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    const l = await ligar(empresa, d1, { mpUsuario: "222" });
    await recusar(empresa, l.conexaoId);
    await enviadoPelaFila(empresa, "chave LIKE '%-r'", []);
    await mp.marcarSemAcesso(empresa, l.conexaoId, await versaoDe(empresa, l.conexaoId));

    const problemas = porEvento(await avisosDe(empresa), "problema");
    expect(problemas).toHaveLength(4);
    expect(problemas.filter((x) => x.chave.endsWith("-s"))).toHaveLength(2);
  });

  it("C6b. perda de acesso direta, sem recusa antes: 1 aviso '-s' por dono", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    const l = await ligar(empresa, d1, { mpUsuario: "222" });
    expect(
      await mp.marcarSemAcesso(empresa, l.conexaoId, await versaoDe(empresa, l.conexaoId)),
    ).toBe(true);

    const problemas = porEvento(await avisosDe(empresa), "problema");
    expect(problemas).toHaveLength(2);
    for (const aviso of problemas) {
      expect(aviso.chave).toBe(`problema:${l.conexaoId}:${await versaoDe(empresa, l.conexaoId)}-s`);
    }
  });

  it("C6d. recusa com avisos já enviados mas sem tentativa (tentativas 0): perda de acesso grava 2 '-s'", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    const l = await ligar(empresa, d1, { mpUsuario: "222" });
    await recusar(empresa, l.conexaoId);
    await fazerComoApp(
      empresa,
      `UPDATE public.avisos_email SET estado = 'enviado', enviado_em = clock_timestamp()
        WHERE tipo = 'pagamento' AND chave LIKE '%-r'`,
      [],
    );
    await mp.marcarSemAcesso(empresa, l.conexaoId, await versaoDe(empresa, l.conexaoId));

    const sa = porEvento(await avisosDe(empresa), "problema").filter((x) => x.chave.endsWith("-s"));
    expect(sa).toHaveLength(2);
  });

  it("C6c. pendente de outra conexão não conta: conta A com recusa, dono troca para B, B perde o acesso", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    const antiga = await ligar(empresa, d1, { mpUsuario: "222" });
    await recusar(empresa, antiga.conexaoId);
    const nova = await ligar(empresa, d1, { mpUsuario: "333" });
    await mp.marcarSemAcesso(empresa, nova.conexaoId, await versaoDe(empresa, nova.conexaoId));

    const sem = porEvento(await avisosDe(empresa), "problema").filter((x) =>
      x.chave.startsWith(`problema:${nova.conexaoId}:`),
    );
    expect(sem).toHaveLength(2);
    expect(sem.every((x) => x.chave.endsWith("-s"))).toBe(true);
  });

  it("C8. confirmar duas vezes em sequência: 1 aviso por dono", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    const sessao = sessaoDeTeste();
    const aut = await autorizar(empresa, { conta: d1, sessao, mpUsuario: "222" });
    const confirmar = () =>
      mp.confirmarAutorizada(empresa, {
        contaId: d1,
        sessaoHash: sessao,
        pedido: aut.pedido,
        ambiente: "producao",
      });

    expect((await confirmar()).tipo).toBe("ligada");
    expect((await confirmar()).tipo).toBe("ja_confirmada");
    expect(porEvento(await avisosDe(empresa), "ligada")).toHaveLength(2);
  });

  it("C8b. confirmar duas vezes com Promise.all: uma liga, a outra vê 'já confirmada'; 1 aviso por dono", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    const sessao = sessaoDeTeste();
    const aut = await autorizar(empresa, { conta: d1, sessao, mpUsuario: "222" });
    const confirmar = () =>
      mp.confirmarAutorizada(empresa, {
        contaId: d1,
        sessaoHash: sessao,
        pedido: aut.pedido,
        ambiente: "producao",
      });

    const resultados = await Promise.all([confirmar(), confirmar()]);
    expect(resultados.map((r) => r.tipo).sort()).toEqual(["ja_confirmada", "ligada"]);
    expect(porEvento(await avisosDe(empresa), "ligada")).toHaveLength(2);
  });

  it("C11. empresa sem dono ativo: conta ligada e 0 avisos", async () => {
    const empresa = await novaEmpresa();
    const avulsa = await novaConta(a);
    const l = await ligar(empresa, avulsa, { mpUsuario: "222" });

    expect(l.trocou).toBe(false);
    expect(await avisosDe(empresa)).toHaveLength(0);
    expect(await mp.situacao(empresa)).toMatchObject({ estado: "ligada" });
  });

  it("C11b. quem confirma não é dono ativo, mas há um dono: autor 'Axiordos'", async () => {
    const empresa = await novaEmpresa();
    await criarDono(empresa, "Ana Dona");
    const avulsa = await novaConta(a);
    await ligar(empresa, avulsa, { mpUsuario: "222" });

    const avisos = await avisosDe(empresa);
    expect(avisos).toHaveLength(1);
    expect(avisos[0]?.conteudo).toMatchObject({ evento: "ligada", autorNome: "Axiordos" });
  });

  it("C12. conta encerrando (trocada e desligada) com recusa e perda de acesso: 0 avisos 'problema'", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");

    // Trocada: a 222 vira encerrando; recusa e perda de acesso nela não geram aviso.
    const velha = await ligar(empresa, d1, { mpUsuario: "222" });
    const nova = await ligar(empresa, d1, { mpUsuario: "333" });
    await recusar(empresa, velha.conexaoId);
    await mp.marcarSemAcesso(empresa, velha.conexaoId, await versaoDe(empresa, velha.conexaoId));

    // Desligada: a 333 vira encerrando; o mesmo vale.
    await mp.desligar(empresa, d1);
    await recusar(empresa, nova.conexaoId);
    await mp.marcarSemAcesso(empresa, nova.conexaoId, await versaoDe(empresa, nova.conexaoId));

    expect(porEvento(await avisosDe(empresa), "problema")).toHaveLength(0);
  });

  it("C12b. conta já sem acesso, perda de acesso de novo com a mesma versão: nenhum aviso a mais", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    const l = await ligar(empresa, d1, { mpUsuario: "222" });
    const versao = await versaoDe(empresa, l.conexaoId);
    await mp.marcarSemAcesso(empresa, l.conexaoId, versao);
    const antes = porEvento(await avisosDe(empresa), "problema").length;

    expect(await mp.marcarSemAcesso(empresa, l.conexaoId, versao)).toBe(true);
    expect(porEvento(await avisosDe(empresa), "problema")).toHaveLength(antes);
  });

  it("C14. recusa com 2 donos; a fila pega um (tentativas 1); perda de acesso: 1 '-s', só para esse dono", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    const d2 = await criarDono(empresa, "Bruno Dono");
    const l = await ligar(empresa, d1, { mpUsuario: "222" });
    await recusar(empresa, l.conexaoId);
    // A fila pega o aviso de d1 (reserva: tentativas 1). O de d2 segue pendente, sem tentativa.
    await fazerComoApp(
      empresa,
      `UPDATE public.avisos_email SET tentativas = 1
        WHERE tipo = 'pagamento' AND conta_id = $1 AND chave LIKE '%-r'`,
      [d1],
    );
    await mp.marcarSemAcesso(empresa, l.conexaoId, await versaoDe(empresa, l.conexaoId));

    const sa = porEvento(await avisosDe(empresa), "problema").filter((x) => x.chave.endsWith("-s"));
    expect(sa.map((x) => x.conta_id)).toEqual([d1]);
    expect(sa.map((x) => x.conta_id)).not.toContain(d2);
  });

  it("C14b. corrida: a fila pega a linha (tentativas 1) e segura; a perda de acesso espera e grava o '-s'", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    const d2 = await criarDono(empresa, "Bruno Dono");
    const l = await ligar(empresa, d1, { mpUsuario: "222" });
    await recusar(empresa, l.conexaoId);
    const versao = await versaoDe(empresa, l.conexaoId);

    // A "fila" (zapat_app) pega o aviso de d1 e fica com a transação aberta.
    const fila = await abrirTransacaoApp(empresa, a.ator);
    await fila.query(
      `UPDATE public.avisos_email SET tentativas = 1
        WHERE tipo = 'pagamento' AND conta_id = $1 AND chave LIKE '%-r'`,
      [d1],
    );
    const pid = await pidDe(fila);
    const marcando = mp.marcarSemAcesso(empresa, l.conexaoId, versao);
    await esperarBloqueioPor(a.dono, pid);
    await fila.query("COMMIT");
    await fila.end();

    expect(await marcando).toBe(true);
    const sa = porEvento(await avisosDe(empresa), "problema").filter((x) => x.chave.endsWith("-s"));
    expect(sa.map((x) => x.conta_id)).toEqual([d1]);
    expect(sa.map((x) => x.conta_id)).not.toContain(d2);
  });

  it("C17a. prazo da espera acabado e confirmar: 0 avisos, nenhuma conexão", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    const sessao = sessaoDeTeste();
    const aut = await autorizar(empresa, { conta: d1, sessao, mpUsuario: "222" });
    await recuarEspera(a, empresa, aut.pedido, 16 * 60);

    const r = await mp.confirmarAutorizada(empresa, {
      contaId: d1,
      sessaoHash: sessao,
      pedido: aut.pedido,
      ambiente: "producao",
    });
    expect(r.tipo).toBe("expirada");
    expect(await avisosDe(empresa)).toHaveLength(0);
    expect(await mp.situacao(empresa)).toBeNull();
  });

  it("C17b. falha forçada no INSERT do aviso: erro interno, 0 avisos, nenhuma conexão, espera viva", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    const sessao = sessaoDeTeste();
    const aut = await autorizar(empresa, { conta: d1, sessao, mpUsuario: "222" });
    const comFalha = criarMpConexoes({ comEmpresa: comFalhaNoAviso, cofre });

    await expect(
      comFalha.confirmarAutorizada(empresa, {
        contaId: d1,
        sessaoHash: sessao,
        pedido: aut.pedido,
        ambiente: "producao",
      }),
    ).rejects.toBeInstanceOf(ErroPagamentos);
    expect(await avisosDe(empresa)).toHaveLength(0);
    expect(await mp.situacao(empresa)).toBeNull();
    expect(await mp.pendenciaDaSessao(empresa, { contaId: d1, sessaoHash: sessao })).toMatchObject({
      pedido: aut.pedido,
    });

    const depois = await mp.confirmarAutorizada(empresa, {
      contaId: d1,
      sessaoHash: sessao,
      pedido: aut.pedido,
      ambiente: "producao",
    });
    expect(depois.tipo).toBe("ligada");
    expect(porEvento(await avisosDe(empresa), "ligada")).toHaveLength(2);
  });

  it("C18. duas empresas ao mesmo tempo: cada uma só com os próprios avisos; a conexão de A não é de B", async () => {
    const empA = await novaEmpresa();
    const empB = await novaEmpresa();
    const donoA1 = await criarDono(empA, "Ana Dona");
    const donoA2 = await criarDono(empA, "Bruno Dono");
    const donoB1 = await criarDono(empB, "Carla Dona");
    const donoB2 = await criarDono(empB, "Dani Dona");

    const [la, lb] = await Promise.all([
      ligar(empA, donoA1, { mpUsuario: "222" }),
      ligar(empB, donoB1, { mpUsuario: "333" }),
    ]);
    await Promise.all([recusar(empA, la.conexaoId), recusar(empB, lb.conexaoId)]);

    const avisosA = await avisosDe(empA);
    const avisosB = await avisosDe(empB);
    expect(avisosA).toHaveLength(4);
    expect(avisosB).toHaveLength(4);
    expect(donosDosAvisos(avisosA)).toEqual(new Set([donoA1, donoA2]));
    expect(donosDosAvisos(avisosB)).toEqual(new Set([donoB1, donoB2]));
    expect(await mp.contaParaAviso(empB, la.conexaoId)).toBeNull();
    expect(await mp.contaParaAviso(empA, la.conexaoId)).not.toBeNull();
  });
});

describe("contaParaAviso: a conta como está na hora do envio", () => {
  it("C19a. ligada com nome: estado, problema, validade e rótulo certos; só os 4 campos", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    const l = await ligar(empresa, d1, {
      mpUsuario: "222",
      rotulo: "Maria Souza (m***@exemplo.com.br)",
    });

    const conta = naoNulo(await mp.contaParaAviso(empresa, l.conexaoId));
    expect(Object.keys(conta).sort()).toEqual(["estado", "expiraEm", "problema", "rotulo"]);
    expect(conta).toMatchObject({
      estado: "ligada",
      problema: null,
      rotulo: "Maria Souza (m***@exemplo.com.br)",
    });
    expect(conta.expiraEm).toBeInstanceOf(Date);
  });

  it("C19b. ligada sem nome: rótulo nulo", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    const l = await ligar(empresa, d1, { mpUsuario: "222", rotulo: null });
    expect(await mp.contaParaAviso(empresa, l.conexaoId)).toMatchObject({ rotulo: null });
  });

  it("C19c. com renovação recusada: estado ligada e o problema", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    const l = await ligar(empresa, d1, { mpUsuario: "222" });
    await recusar(empresa, l.conexaoId);
    expect(await mp.contaParaAviso(empresa, l.conexaoId)).toMatchObject({
      estado: "ligada",
      problema: "renovacao_recusada",
    });
  });

  it("C19d. sem acesso: estado sem_acesso", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    const l = await ligar(empresa, d1, { mpUsuario: "222" });
    await mp.marcarSemAcesso(empresa, l.conexaoId, await versaoDe(empresa, l.conexaoId));
    expect(await mp.contaParaAviso(empresa, l.conexaoId)).toMatchObject({
      estado: "sem_acesso",
      problema: "sem_acesso",
    });
  });

  it("C19e. encerrando (trocada): estado encerrando", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    const velha = await ligar(empresa, d1, { mpUsuario: "222" });
    await ligar(empresa, d1, { mpUsuario: "333" });
    expect(await mp.contaParaAviso(empresa, velha.conexaoId)).toMatchObject({
      estado: "encerrando",
    });
  });

  it("C19f. rótulo corrompido: rotulo nulo, sem erro", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    const l = await ligar(empresa, d1, { mpUsuario: "222", rotulo: "Maria Souza" });
    await corromperRotuloDaConexao(empresa, l.conexaoId);
    expect(await mp.contaParaAviso(empresa, l.conexaoId)).toMatchObject({ rotulo: null });
  });

  it("C19g. conexão sem chave: expiraEm nulo; conexão que não existe: null", async () => {
    const empresa = await novaEmpresa();
    const conexao = await ligarConexao(a, empresa, { mpUsuario: "444" });
    expect(await mp.contaParaAviso(empresa, conexao)).toMatchObject({ expiraEm: null });
    expect(await mp.contaParaAviso(empresa, await novaConta(a))).toBeNull();
    expect(await mp.contaParaAviso(empresa, "nao-e-uuid")).toBeNull();
  });
});

describe("C10a. o aviso não guarda o nome, as chaves nem o código da conta", () => {
  it("nenhum conteúdo nem chave tem o rótulo ou as credenciais", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    const primeira = await ligar(empresa, d1, {
      mpUsuario: "222",
      rotulo: "Maria Souza (m***@exemplo.com.br)",
    });
    const segunda = await ligar(empresa, d1, { mpUsuario: "333", rotulo: "Maria Souza" });
    await recusar(empresa, segunda.conexaoId);
    await mp.marcarSemAcesso(
      empresa,
      segunda.conexaoId,
      await versaoDe(empresa, segunda.conexaoId),
    );
    await mp.desligar(empresa, d1);

    const linhas = await donoQuery<{ texto: string; chave: string }>(
      a,
      `SELECT conteudo::text AS texto, chave FROM public.avisos_email WHERE empresa_id = $1`,
      [empresa],
      empresa,
    );
    expect(linhas.length).toBeGreaterThan(0);
    const segredos = [
      "Maria",
      "m***@exemplo.com.br",
      primeira.credencial.acesso,
      primeira.credencial.renovacao,
      segunda.credencial.acesso,
      segunda.credencial.renovacao,
    ];
    const vazou = linhas.some((l) =>
      segredos.some((s) => l.texto.includes(s) || l.chave.includes(s)),
    );
    expect(vazou).toBe(false);
  });
});

describe("M. o banco recusa o que o app não pode gravar", () => {
  async function inserir(
    empresa: EmpresaId,
    conta: ContaId,
    tipo: string,
    conteudo: unknown,
    chave: string | null,
    mudanca: string | null = null,
  ): Promise<void> {
    await a.comEmpresa(
      empresa,
      (tx) =>
        tx.query(
          `INSERT INTO public.avisos_email (empresa_id, conta_id, tipo, conteudo, chave, mudanca_id)
           VALUES ($1, $2, $3, $4::jsonb, $5, $6)`,
          [
            empresa,
            conta,
            tipo,
            conteudo === null ? null : JSON.stringify(conteudo),
            chave,
            mudanca,
          ],
        ),
      { atorId: conta },
    );
  }

  const conteudo = {
    evento: "problema",
    conexaoId: "0b6f1c2e-7a3d-4e8f-9c1a-2d3e4f5a6b7c",
    contaNumero: "222",
  };
  const conexao = "0b6f1c2e-7a3d-4e8f-9c1a-2d3e4f5a6b7c";

  it("M1. CHECKs: tipo desconhecido, pagamento sem chave, sem conteúdo ou com mudança; ligada com chave; chave fora do formato", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    const chaveOk = `problema:${conexao}:1-r`;

    const casos: Array<{ nome: string; erro: () => Promise<unknown>; constraint: string }> = [
      {
        nome: "tipo desconhecido",
        erro: () => inserir(empresa, d1, "outro", conteudo, chaveOk),
        constraint: "avisos_email_tipo_coerente",
      },
      {
        nome: "pagamento sem chave",
        erro: () => inserir(empresa, d1, "pagamento", conteudo, null),
        constraint: "avisos_email_tipo_coerente",
      },
      {
        nome: "pagamento sem conteúdo",
        erro: () => inserir(empresa, d1, "pagamento", null, chaveOk),
        constraint: "avisos_email_tipo_coerente",
      },
      {
        nome: "pagamento com mudança",
        erro: () => inserir(empresa, d1, "pagamento", conteudo, chaveOk, randomUUID()),
        constraint: "avisos_email_tipo_coerente",
      },
      {
        nome: "mudança com chave (D13)",
        erro: () => inserir(empresa, d1, "mudanca", null, chaveOk, randomUUID()),
        constraint: "avisos_email_tipo_coerente",
      },
      {
        nome: "ligada com chave",
        erro: () =>
          inserir(
            empresa,
            d1,
            "ligada",
            { ...conteudo, evento: "ligada", autorNome: "X" },
            chaveOk,
          ),
        constraint: "avisos_email_tipo_coerente",
      },
      {
        nome: "chave em maiúscula",
        erro: () => inserir(empresa, d1, "pagamento", conteudo, `problema:${conexao}:1-R`),
        constraint: "avisos_email_chave_valida",
      },
      {
        nome: "chave sem as três partes",
        erro: () => inserir(empresa, d1, "pagamento", conteudo, "problema:1-r"),
        constraint: "avisos_email_chave_valida",
      },
      {
        nome: "chave com 41 letras no fim",
        erro: () =>
          inserir(empresa, d1, "pagamento", conteudo, `problema:${conexao}:${"a".repeat(41)}`),
        constraint: "avisos_email_chave_valida",
      },
    ];
    for (const caso of casos) {
      const erro = await erroDe(caso.erro());
      expect(erro.code, caso.nome).toBe("23514");
      expect(erro.constraint, caso.nome).toBe(caso.constraint);
    }
  });

  it("M2. mesma chave e mesmo dono duas vezes: 23505; outro dono com a mesma chave: aceito", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    const d2 = await criarDono(empresa, "Bruno Dono");
    const chave = `problema:${conexao}:1-r`;
    await inserir(empresa, d1, "pagamento", conteudo, chave);

    const repetido = await erroDe(inserir(empresa, d1, "pagamento", conteudo, chave));
    expect(repetido.code).toBe("23505");
    expect(repetido.constraint).toBe("avisos_email_pagamento_key");

    await inserir(empresa, d2, "pagamento", conteudo, chave);
    expect(await avisosDe(empresa)).toHaveLength(2);
  });

  it("M3. o app não altera a chave nem o conteúdo do aviso: 42501", async () => {
    const empresa = await novaEmpresa();
    const d1 = await criarDono(empresa, "Ana Dona");
    await inserir(empresa, d1, "pagamento", conteudo, `problema:${conexao}:1-r`);
    const [aviso] = await avisosDe(empresa);
    const id = naoNulo(aviso).id;

    const chave = await erroDe(
      a.comEmpresa(
        empresa,
        (tx) => tx.query("UPDATE public.avisos_email SET chave = $2 WHERE id = $1", [id, "x"]),
        { atorId: a.ator },
      ),
    );
    expect(chave.code).toBe("42501");
    const corpo = await erroDe(
      a.comEmpresa(
        empresa,
        (tx) =>
          tx.query("UPDATE public.avisos_email SET conteudo = $2::jsonb WHERE id = $1", [id, "{}"]),
        { atorId: a.ator },
      ),
    );
    expect(corpo.code).toBe("42501");
  });
});

/** Liga a conta num ambiente dado (o da credencial e o da configuração são o mesmo). */
async function ligarNoAmbiente(
  empresa: EmpresaId,
  conta: ContaId,
  ambiente: "teste" | "producao",
  mpUsuario: string,
): Promise<{ readonly conexaoId: string; readonly trocou: boolean }> {
  const sessao = sessaoDeTeste();
  const { estado } = await mp.iniciarAutorizacao(empresa, { contaId: conta, sessaoHash: sessao });
  await mp.consumirAutorizacao(empresa, { contaId: conta, sessaoHash: sessao, estado });
  const credencial = credencialDeTeste({ mpUsuario, ambiente });
  expect(
    await mp.guardarAutorizada(empresa, {
      contaId: conta,
      sessaoHash: sessao,
      estado,
      credencial,
      rotulo: null,
    }),
  ).toBe(true);
  const pendencia = naoNulo(
    await mp.pendenciaDaSessao(empresa, { contaId: conta, sessaoHash: sessao }),
  );
  const r = await mp.confirmarAutorizada(empresa, {
    contaId: conta,
    sessaoHash: sessao,
    pedido: pendencia.pedido,
    ambiente,
  });
  if (r.tipo !== "ligada") {
    throw new Error(`a confirmação devolveu ${r.tipo}`);
  }
  return { conexaoId: r.conexaoId, trocou: r.trocou };
}

describe("D. correção 1: o banco separa ligar de trocar", () => {
  it("D11. ligar 222, desligar, ligar 333: o último aviso de cada dono é 'ligada', sem contaAnterior", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    await ligar(empresa, ana, { mpUsuario: "222" });
    expect(await mp.desligar(empresa, ana)).toBe(true);
    await ligar(empresa, ana, { mpUsuario: "333" });

    const ordenados = await donoQuery<{ conta_id: string; conteudo: Record<string, unknown> }>(
      a,
      `SELECT conta_id, conteudo FROM public.avisos_email
        WHERE tipo = 'pagamento' ORDER BY criado_em, id`,
      [],
      empresa,
    );
    const donos = new Set(ordenados.map((x) => x.conta_id));
    expect(donos.size).toBe(2);
    for (const dono of donos) {
      const deste = ordenados.filter((x) => x.conta_id === dono);
      const ultimo = naoNulo(deste[deste.length - 1]).conteudo;
      expect(ultimo.evento).toBe("ligada");
      expect("contaAnterior" in ultimo).toBe(false);
      expect(ultimo.contaNumero).toBe("333");
    }
  });

  it("D12. mesmo número 222, primeiro no ambiente de teste e depois no de produção: 'trocada', com contaAnterior 222", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    const teste = await ligarNoAmbiente(empresa, ana, "teste", "222");
    const producao = await ligarNoAmbiente(empresa, ana, "producao", "222");
    expect(teste.trocou).toBe(false);
    expect(producao.trocou).toBe(true);

    const trocadas = porEvento(await avisosDe(empresa), "trocada");
    expect(trocadas).toHaveLength(2);
    for (const aviso of trocadas) {
      expect(aviso.conteudo).toMatchObject({
        evento: "trocada",
        conexaoId: producao.conexaoId,
        contaNumero: "222",
        contaAnterior: "222",
      });
    }
  });
});
