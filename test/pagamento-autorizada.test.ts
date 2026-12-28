import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CampoCifrado, Cofre } from "../src/db/chaves.ts";
import type { ComEmpresa } from "../src/db/com-empresa.ts";
import { type CredencialMp, criarMpConexoes, type MpConexoes } from "../src/db/mp-conexoes.ts";
import { ErroPagamentos } from "../src/db/pagamentos.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { type AmbienteMp, VALIDADE_CONFIRMACAO_MIN } from "../src/dominio/pagamento.ts";
import { gerarCodigoLink, sha256 } from "../src/seguranca/token.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  fecharAmbiente,
  limparTudo,
  semearEmpresa,
} from "./ajudantes/agenda.ts";
import {
  autorizacaoNoPasso,
  cofreDeTeste,
  credencialDeTeste,
  novaConta,
  recuarEspera,
  sessaoDeTeste,
  vencerChaveDaEspera,
} from "./ajudantes/mercado-pago-banco.ts";
import { donoQuery, mundoPagamento } from "./ajudantes/pagamento.ts";

/**
 * Conta a confirmar (B2a, PR A, etapa 3): guardar, mostrar, confirmar, descartar e vencer a conta
 * autorizada, e a situação com o nome e a validade. Banco de verdade; o MP não é chamado (as
 * credenciais são inventadas). A confirmação é a única que muda a conexão.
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

type LinhaAutorizacao = {
  desfecho: string | null;
  acesso: Buffer | null;
  renovacao: Buffer | null;
  conta_rotulo: Buffer | null;
  resolvida_em: Date | null;
  autorizada_em: Date | null;
  confirmar_ate: Date | null;
  usada_em: Date | null;
};

type FotoConexao = {
  id: string;
  estado: string;
  mp_usuario: string;
  ambiente: string;
  ligada_por: string;
  ligada_em: Date;
  apagar_chave_em: Date | null;
  problema: string | null;
  rotulo: Buffer | null;
  versao: number | null;
  acesso: Buffer | null;
  renovacao: Buffer | null;
  expira_em: Date | null;
};

interface Autorizada {
  readonly estado: string;
  readonly credencial: CredencialMp;
  readonly pedido: string;
}

/** Uma chamada de guardar que deve ser recusada, numa situação em que só um dado está errado. */
type Recusa = (empresa: EmpresaId, conta: ContaId, sessao: Buffer) => Promise<boolean>;

/** Valor que não pode ser nulo: o teste para se o banco devolveu outra coisa. */
function naoNulo<T>(valor: T | null | undefined): T {
  if (valor === null || valor === undefined) {
    throw new Error("valor nulo onde o teste espera um valor");
  }
  return valor;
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

/** Guarda a conta do MP à espera e devolve o que a tela mostraria (o `pedido`). */
async function autorizar(
  empresa: EmpresaId,
  o: {
    conta: ContaId;
    sessao: Buffer;
    mpUsuario?: string;
    rotulo?: string | null;
    expiraEmSegundos?: number;
  },
): Promise<Autorizada> {
  const estado = await tentativaUsada(empresa, o.conta, o.sessao);
  const credencial = credencialDeTeste({
    mpUsuario: o.mpUsuario ?? "222",
    ambiente: "producao",
    expiraEmSegundos: o.expiraEmSegundos ?? 21600,
  });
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
  expect(pendencia).not.toBeNull();
  return { estado, credencial, pedido: pendencia?.pedido ?? "" };
}

function confirmar(
  empresa: EmpresaId,
  conta: ContaId,
  sessao: Buffer,
  pedido: string,
  ambiente: AmbienteMp = "producao",
) {
  return mp.confirmarAutorizada(empresa, { contaId: conta, sessaoHash: sessao, pedido, ambiente });
}

function descartar(empresa: EmpresaId, conta: ContaId, sessao: Buffer, pedido: string) {
  return mp.descartarAutorizada(empresa, { contaId: conta, sessaoHash: sessao, pedido });
}

async function linhaDaAutorizacao(empresa: EmpresaId, id: string): Promise<LinhaAutorizacao> {
  const rows = await donoQuery<LinhaAutorizacao>(
    a,
    `SELECT desfecho, acesso, renovacao, conta_rotulo, resolvida_em, autorizada_em,
            confirmar_ate, usada_em
       FROM public.mp_autorizacoes WHERE id = $1`,
    [id],
    empresa,
  );
  return naoNulo(rows[0]);
}

/** As conexões e as chaves como o banco as tem, com os bytes cifrados (mudança aparece). */
function fotoConexoes(empresa: EmpresaId): Promise<FotoConexao[]> {
  return donoQuery<FotoConexao>(
    a,
    `SELECT m.id, m.estado, m.mp_usuario, m.ambiente, m.ligada_por, m.ligada_em,
            m.apagar_chave_em, m.problema, m.rotulo, k.versao, k.acesso, k.renovacao,
            k.expira_em
       FROM public.mp_conexoes m
       LEFT JOIN public.mp_chaves k ON k.empresa_id = m.empresa_id AND k.conexao_id = m.id
      WHERE m.empresa_id = $1
      ORDER BY m.id`,
    [empresa],
    empresa,
  );
}

async function contar(empresa: EmpresaId, sql: string, valores: unknown[] = []): Promise<number> {
  const rows = await donoQuery<{ n: number }>(
    a,
    `SELECT count(*)::int AS n ${sql}`,
    valores,
    empresa,
  );
  return naoNulo(rows[0]).n;
}

function decifrar(empresa: EmpresaId, campo: CampoCifrado, valor: Buffer): Promise<string> {
  return cofre.daEmpresa(empresa).then((c) => c.decifrar(campo, valor));
}

async function pendenciaDe(empresa: EmpresaId, conta: ContaId, sessao: Buffer) {
  return mp.pendenciaDaSessao(empresa, { contaId: conta, sessaoHash: sessao });
}

describe("G. guardar a conta autorizada, sem ligar", () => {
  it("G1. guardar 222 com rótulo: nenhuma conexão nem chave; chaves e nome cifrados e iguais aos dados", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const rotulo = "Maria Souza (m***@exemplo.com.br)";
    const aut = await autorizar(empresa, {
      conta,
      sessao: sessaoDeTeste(),
      mpUsuario: "222",
      rotulo,
    });

    expect(await contar(empresa, "FROM public.mp_conexoes")).toBe(0);
    expect(await contar(empresa, "FROM public.mp_chaves")).toBe(0);

    const linha = await linhaDaAutorizacao(empresa, aut.pedido);
    const acesso = naoNulo(linha.acesso);
    const renovacao = naoNulo(linha.renovacao);
    const nome = naoNulo(linha.conta_rotulo);
    expect(acesso[0]).toBe(1);
    expect(renovacao[0]).toBe(1);
    expect(nome[0]).toBe(1);
    expect(nome.includes(Buffer.from(rotulo))).toBe(false);
    expect(acesso.includes(Buffer.from(aut.credencial.acesso))).toBe(false);

    expect(await decifrar(empresa, "mp_autorizacoes.acesso", acesso)).toBe(aut.credencial.acesso);
    expect(await decifrar(empresa, "mp_autorizacoes.renovacao", renovacao)).toBe(
      aut.credencial.renovacao,
    );
    expect(await decifrar(empresa, "mp_autorizacoes.conta_rotulo", nome)).toBe(rotulo);
  });

  it("G2. o prazo gravado é VALIDADE_CONFIRMACAO_MIN minutos, do banco", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const aut = await autorizar(empresa, { conta, sessao: sessaoDeTeste() });

    const rows = await donoQuery<{ certo: boolean }>(
      a,
      `SELECT confirmar_ate - autorizada_em = make_interval(mins => $2::integer) AS certo
         FROM public.mp_autorizacoes WHERE id = $1`,
      [aut.pedido, VALIDADE_CONFIRMACAO_MIN],
      empresa,
    );
    expect(naoNulo(rows[0]).certo).toBe(true);
  });

  it("G3. chave_expira_em com 21.600 s fica entre 21.590 e 21.600 s depois de agora", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const aut = await autorizar(empresa, {
      conta,
      sessao: sessaoDeTeste(),
      expiraEmSegundos: 21600,
    });

    const rows = await donoQuery<{ s: number }>(
      a,
      `SELECT EXTRACT(EPOCH FROM (chave_expira_em - clock_timestamp()))::double precision AS s
         FROM public.mp_autorizacoes WHERE id = $1`,
      [aut.pedido],
      empresa,
    );
    const s = naoNulo(rows[0]).s;
    expect(s).toBeGreaterThanOrEqual(21590);
    expect(s).toBeLessThanOrEqual(21600);
  });

  // Cada recusa vem de uma tentativa válida em todo o resto; só uma coisa está errada.
  it.each<[string, Recusa]>([
    [
      "tentativa ainda não usada",
      async (e: EmpresaId, conta: ContaId, sessao: Buffer) => {
        const { estado } = await mp.iniciarAutorizacao(e, { contaId: conta, sessaoHash: sessao });
        return mp.guardarAutorizada(e, {
          contaId: conta,
          sessaoHash: sessao,
          estado,
          credencial: credencialDeTeste(),
          rotulo: null,
        });
      },
    ],
    [
      "estado inexistente",
      (e: EmpresaId, conta: ContaId, sessao: Buffer) =>
        mp.guardarAutorizada(e, {
          contaId: conta,
          sessaoHash: sessao,
          estado: gerarCodigoLink(),
          credencial: credencialDeTeste(),
          rotulo: null,
        }),
    ],
    [
      "estado malformado",
      (e: EmpresaId, conta: ContaId, sessao: Buffer) =>
        mp.guardarAutorizada(e, {
          contaId: conta,
          sessaoHash: sessao,
          estado: "abc",
          credencial: credencialDeTeste(),
          rotulo: null,
        }),
    ],
    [
      "outra sessão",
      async (e: EmpresaId, conta: ContaId, sessao: Buffer) => {
        const estado = await tentativaUsada(e, conta, sessao);
        return mp.guardarAutorizada(e, {
          contaId: conta,
          sessaoHash: sessaoDeTeste(),
          estado,
          credencial: credencialDeTeste(),
          rotulo: null,
        });
      },
    ],
    [
      "outra pessoa",
      async (e: EmpresaId, conta: ContaId, sessao: Buffer) => {
        const estado = await tentativaUsada(e, conta, sessao);
        return mp.guardarAutorizada(e, {
          contaId: await novaConta(a),
          sessaoHash: sessao,
          estado,
          credencial: credencialDeTeste(),
          rotulo: null,
        });
      },
    ],
    [
      "outra empresa",
      async (e: EmpresaId, conta: ContaId, sessao: Buffer) => {
        const estado = await tentativaUsada(e, conta, sessao);
        const outra = await semearEmpresa(a);
        return mp.guardarAutorizada(outra, {
          contaId: conta,
          sessaoHash: sessao,
          estado,
          credencial: credencialDeTeste(),
          rotulo: null,
        });
      },
    ],
    [
      "hash de sessão de 31 bytes",
      async (e: EmpresaId, conta: ContaId, sessao: Buffer) => {
        const estado = await tentativaUsada(e, conta, sessao);
        return mp.guardarAutorizada(e, {
          contaId: conta,
          sessaoHash: Buffer.alloc(31),
          estado,
          credencial: credencialDeTeste(),
          rotulo: null,
        });
      },
    ],
  ])(
    "G4. guardar recusado (%s): false, e a espera viva segue com as chaves",
    async (_nome, chamada) => {
      const empresa = await semearEmpresa(a);
      const conta = await novaConta(a);
      const sessao = sessaoDeTeste();
      const viva = await autorizar(empresa, { conta, sessao, mpUsuario: "222", rotulo: "Viva" });
      // Uma tentativa usada e sem chaves desta mesma pessoa e sessão: o caso em que tirar a condição
      // do `WHERE` faria a recusa virar aceite.
      await tentativaUsada(empresa, conta, sessao);

      expect(await chamada(empresa, conta, sessao)).toBe(false);

      const linha = await linhaDaAutorizacao(empresa, viva.pedido);
      expect(linha.acesso).not.toBeNull();
      expect(await pendenciaDe(empresa, conta, sessao)).toMatchObject({ pedido: viva.pedido });
    },
  );

  it("G4. guardar de novo com o mesmo estado: false na segunda vez", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const estado = await tentativaUsada(empresa, conta, sessao);
    const credencial = credencialDeTeste();
    const guardar = () =>
      mp.guardarAutorizada(empresa, {
        contaId: conta,
        sessaoHash: sessao,
        estado,
        credencial,
        rotulo: null,
      });

    expect(await guardar()).toBe(true);
    expect(await guardar()).toBe(false);
  });

  it("G5. credencial sem acesso: dado_incoerente, e a tentativa segue usada e sem chaves", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const estado = await tentativaUsada(empresa, conta, sessao);

    await expect(
      mp.guardarAutorizada(empresa, {
        contaId: conta,
        sessaoHash: sessao,
        estado,
        credencial: credencialDeTeste({ acesso: "" }),
        rotulo: null,
      }),
    ).rejects.toBeInstanceOf(ErroPagamentos);
    await expect(
      mp.guardarAutorizada(empresa, {
        contaId: conta,
        sessaoHash: sessao,
        estado,
        credencial: credencialDeTeste({ acesso: "" }),
        rotulo: null,
      }),
    ).rejects.toMatchObject({ codigo: "dado_incoerente" });

    const linhaPeloEstado = naoNulo(
      (
        await donoQuery<LinhaAutorizacao>(
          a,
          `SELECT desfecho, acesso, renovacao, conta_rotulo, resolvida_em, autorizada_em,
                  confirmar_ate, usada_em
             FROM public.mp_autorizacoes WHERE estado_hash = $1::bytea`,
          [sha256(estado)],
          empresa,
        )
      )[0],
    );
    expect(linhaPeloEstado.usada_em).not.toBeNull();
    expect(linhaPeloEstado.acesso).toBeNull();
    expect(linhaPeloEstado.desfecho).toBeNull();
  });
});

describe("P. a conta à espera, como a tela a mostra", () => {
  it("P1. a própria sessão vê exatamente pedido, mpUsuario, ambiente, rotulo e confirmarAte", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const aut = await autorizar(empresa, { conta, sessao, rotulo: "Maria Souza" });

    const pendencia = naoNulo(await pendenciaDe(empresa, conta, sessao));
    expect(Object.keys(pendencia).sort()).toEqual(
      ["ambiente", "confirmarAte", "mpUsuario", "pedido", "rotulo"].sort(),
    );
    expect(pendencia.pedido).toBe(aut.pedido);
    expect(pendencia.mpUsuario).toBe("222");
    expect(pendencia.ambiente).toBe("producao");
    expect(pendencia.rotulo).toBe("Maria Souza");
    expect(pendencia.confirmarAte).toBeInstanceOf(Date);
  });

  it.each<[string, (empresa: EmpresaId, conta: ContaId, sessao: Buffer) => Promise<unknown>]>([
    ["outra sessão", (e, conta) => pendenciaDe(e, conta, sessaoDeTeste())],
    ["outra pessoa", async (e, _conta, sessao) => pendenciaDe(e, await novaConta(a), sessao)],
    [
      "outra empresa",
      async (_e, conta, sessao) => pendenciaDe(await semearEmpresa(a), conta, sessao),
    ],
  ])("P1. sem espera para quem pergunta (%s): null", async (_nome, pergunta) => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    await autorizar(empresa, { conta, sessao });
    expect(await pergunta(empresa, conta, sessao)).toBeNull();
  });

  it("P1. com o prazo passado (960 s): null", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const aut = await autorizar(empresa, { conta, sessao });
    await recuarEspera(a, empresa, aut.pedido, 960);
    expect(await pendenciaDe(empresa, conta, sessao)).toBeNull();
  });

  it("P1. faltando 60 s (840 s recuados): a espera aparece", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const aut = await autorizar(empresa, { conta, sessao });
    await recuarEspera(a, empresa, aut.pedido, 840);
    expect(await pendenciaDe(empresa, conta, sessao)).toMatchObject({ pedido: aut.pedido });
  });

  it("P1b. tentativa usada e sem chaves: null (a conta ainda não foi autorizada)", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    await tentativaUsada(empresa, conta, sessao);
    expect(await pendenciaDe(empresa, conta, sessao)).toBeNull();
  });

  it("P2. sem rótulo: rotulo null", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    await autorizar(empresa, { conta, sessao, rotulo: null });
    expect(await pendenciaDe(empresa, conta, sessao)).toMatchObject({ rotulo: null });
  });
});

describe("A. confirmar a conta mostrada", () => {
  it("A4a. sem conta antes: ligada, trocou false; chaves na conexão; autorização confirmada e sem chaves", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const aut = await autorizar(empresa, { conta, sessao, mpUsuario: "222", rotulo: null });

    const resultado = await confirmar(empresa, conta, sessao, aut.pedido);
    expect(resultado.tipo).toBe("ligada");
    if (resultado.tipo !== "ligada") {
      throw new Error("a confirmação devia ligar");
    }
    expect(resultado.trocou).toBe(false);

    const [conexao] = await fotoConexoes(empresa);
    expect(conexao?.id).toBe(resultado.conexaoId);
    expect(conexao?.estado).toBe("ligada");
    expect(conexao?.ligada_por).toBe(conta);
    expect(conexao?.versao).toBe(1);

    const chave = await mp.chave(empresa, resultado.conexaoId);
    expect(chave?.acesso).toBe(aut.credencial.acesso);

    const linha = await linhaDaAutorizacao(empresa, aut.pedido);
    expect(linha.desfecho).toBe("confirmada");
    expect(linha.acesso).toBeNull();
    expect(linha.renovacao).toBeNull();
    expect(linha.conta_rotulo).toBeNull();
    expect(linha.resolvida_em).not.toBeNull();

    expect(
      await donoQuery<{ n: number }>(
        a,
        "SELECT count(*)::int AS n FROM plataforma.tarefas_pagamento WHERE tarefa = 'descartar_autorizacao' AND id = $1",
        [aut.pedido],
      ),
    ).toEqual([{ n: 0 }]);
  });

  it("A4b. com a 111 ligada: trocou true; a 111 vai a encerrando com prazo; a 222 é a única ligada", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    await mp.ligar(empresa, conta, credencialDeTeste({ mpUsuario: "111" }));
    const aut = await autorizar(empresa, { conta, sessao, mpUsuario: "222" });

    const resultado = await confirmar(empresa, conta, sessao, aut.pedido);
    expect(resultado).toMatchObject({ tipo: "ligada", trocou: true });

    const conexoes = await fotoConexoes(empresa);
    const velha = conexoes.find((c) => c.mp_usuario === "111");
    expect(velha?.estado).toBe("encerrando");
    expect(velha?.apagar_chave_em).not.toBeNull();
    expect(conexoes.find((c) => c.mp_usuario === "222")?.estado).toBe("ligada");
    expect(conexoes.filter((c) => c.estado === "ligada")).toHaveLength(1);
  });

  it("A5. 111 ligada e autorizada de novo: mesma conexão, versão 1 para 2, nada encerrando, trocou false", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const ligada = await mp.ligar(empresa, conta, credencialDeTeste({ mpUsuario: "111" }));
    const aut = await autorizar(empresa, { conta, sessao, mpUsuario: "111" });

    const resultado = await confirmar(empresa, conta, sessao, aut.pedido);
    expect(resultado).toEqual({ tipo: "ligada", conexaoId: ligada.conexaoId, trocou: false });

    const conexoes = await fotoConexoes(empresa);
    expect(conexoes).toHaveLength(1);
    expect(conexoes[0]?.versao).toBe(2);
    expect(await contar(empresa, "FROM public.mp_conexoes WHERE estado = 'encerrando'")).toBe(0);
  });

  it("A5b. a validade vem da autorização: chave entre 21.590 e 21.600 s, renovação na metade", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const aut = await autorizar(empresa, { conta, sessao, expiraEmSegundos: 21600 });
    const resultado = await confirmar(empresa, conta, sessao, aut.pedido);
    if (resultado.tipo !== "ligada") {
      throw new Error("a confirmação devia ligar");
    }

    const rows = await donoQuery<{ validade: number; espera: number }>(
      a,
      `SELECT EXTRACT(EPOCH FROM (expira_em - clock_timestamp()))::double precision AS validade,
              EXTRACT(EPOCH FROM (renovando_ate - clock_timestamp()))::double precision AS espera
         FROM public.mp_chaves WHERE conexao_id = $1`,
      [resultado.conexaoId],
      empresa,
    );
    const linha = naoNulo(rows[0]);
    expect(linha.validade).toBeGreaterThanOrEqual(21590);
    expect(linha.validade).toBeLessThanOrEqual(21600);
    expect(linha.espera).toBeGreaterThanOrEqual(10790);
    expect(linha.espera).toBeLessThanOrEqual(10800);
  });

  it("A6. 111 ligada; 222 à espera com prazo passado: expirada, nada muda nas conexões, autorização vencida", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    await mp.ligar(empresa, conta, credencialDeTeste({ mpUsuario: "111" }));
    const aut = await autorizar(empresa, { conta, sessao, mpUsuario: "222" });
    await recuarEspera(a, empresa, aut.pedido, 960);
    const antes = await fotoConexoes(empresa);

    expect(await confirmar(empresa, conta, sessao, aut.pedido)).toEqual({ tipo: "expirada" });

    expect(await fotoConexoes(empresa)).toEqual(antes);
    const linha = await linhaDaAutorizacao(empresa, aut.pedido);
    expect(linha.desfecho).toBe("vencida");
    expect(linha.acesso).toBeNull();
    expect(linha.renovacao).toBeNull();
    expect(linha.conta_rotulo).toBeNull();
  });

  it("A6b. faltando 60 s (840 s recuados): ligada", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const aut = await autorizar(empresa, { conta, sessao });
    await recuarEspera(a, empresa, aut.pedido, 840);
    expect(await confirmar(empresa, conta, sessao, aut.pedido)).toMatchObject({ tipo: "ligada" });
  });

  it("A9. duas abas (111, depois 222) e depois outro dono (333): uma espera com chaves por vez; a substituída não confirma", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const outra = await novaConta(a);
    const outraSessao = sessaoDeTeste();

    const aba1 = await autorizar(empresa, { conta, sessao, mpUsuario: "111" });
    const aba2 = await autorizar(empresa, { conta, sessao, mpUsuario: "222" });
    expect(await contar(empresa, "FROM public.mp_autorizacoes WHERE acesso IS NOT NULL")).toBe(1);
    expect((await linhaDaAutorizacao(empresa, aba1.pedido)).desfecho).toBe("substituida");
    expect((await linhaDaAutorizacao(empresa, aba1.pedido)).acesso).toBeNull();

    const dono2 = await autorizar(empresa, { conta: outra, sessao: outraSessao, mpUsuario: "333" });
    expect(await contar(empresa, "FROM public.mp_autorizacoes WHERE acesso IS NOT NULL")).toBe(1);
    const substituida = await linhaDaAutorizacao(empresa, aba2.pedido);
    expect(substituida.desfecho).toBe("substituida");
    expect(substituida.acesso).toBeNull();

    expect(await confirmar(empresa, conta, sessao, aba2.pedido)).toEqual({ tipo: "expirada" });
    expect(await confirmar(empresa, outra, outraSessao, dono2.pedido)).toMatchObject({
      tipo: "ligada",
    });
  });

  it("A9b. espera com prazo passado (ainda não vencida): autorizar outra substitui a antiga, sem erro de índice único", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const antiga = await autorizar(empresa, { conta, sessao, mpUsuario: "111" });
    await recuarEspera(a, empresa, antiga.pedido, 960);

    const nova = await autorizar(empresa, { conta, sessao, mpUsuario: "222" });

    expect((await linhaDaAutorizacao(empresa, antiga.pedido)).desfecho).toBe("substituida");
    expect(nova.pedido).not.toBe(antiga.pedido);
  });

  it("A10. confirmar um pedido substituído, de outra sessão, de outro dono, de outra empresa, ou malformado: expirada, e a espera viva segue", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const substituida = await autorizar(empresa, { conta, sessao, mpUsuario: "111" });
    const viva = await autorizar(empresa, { conta, sessao, mpUsuario: "222" });
    const antes = await fotoConexoes(empresa);

    expect(await confirmar(empresa, conta, sessao, substituida.pedido)).toEqual({
      tipo: "expirada",
    });
    expect(await confirmar(empresa, conta, sessaoDeTeste(), viva.pedido)).toEqual({
      tipo: "expirada",
    });
    expect(await confirmar(empresa, await novaConta(a), sessao, viva.pedido)).toEqual({
      tipo: "expirada",
    });
    expect(await confirmar(await semearEmpresa(a), conta, sessao, viva.pedido)).toEqual({
      tipo: "expirada",
    });
    expect(await confirmar(empresa, conta, sessao, "abc")).toEqual({ tipo: "expirada" });
    expect(await confirmar(empresa, conta, sessao, "")).toEqual({ tipo: "expirada" });

    expect(await fotoConexoes(empresa)).toEqual(antes);
    expect(await pendenciaDe(empresa, conta, sessao)).toMatchObject({ pedido: viva.pedido });
  });

  it("A12. confirmar duas vezes: ligada e depois ja_confirmada; versão e hora da ligação não mudam", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const aut = await autorizar(empresa, { conta, sessao, mpUsuario: "222" });

    expect(await confirmar(empresa, conta, sessao, aut.pedido)).toMatchObject({ tipo: "ligada" });
    const depois = await fotoConexoes(empresa);

    expect(await confirmar(empresa, conta, sessao, aut.pedido)).toEqual({ tipo: "ja_confirmada" });
    expect(await fotoConexoes(empresa)).toEqual(depois);
    expect(depois[0]?.versao).toBe(1);
  });

  it("A12b. confirmar 222, ligar 333, e repetir a confirmação da 222: ja_confirmada; 333 segue ligada", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const aut = await autorizar(empresa, { conta, sessao, mpUsuario: "222" });
    await confirmar(empresa, conta, sessao, aut.pedido);
    await mp.ligar(empresa, conta, credencialDeTeste({ mpUsuario: "333" }));

    expect(await confirmar(empresa, conta, sessao, aut.pedido)).toEqual({ tipo: "ja_confirmada" });
    expect((await mp.situacao(empresa))?.mpUsuario).toBe("333");
  });

  it("A21. vencer a chave da espera (dentro dos 15 min), depois confirmar com 111 ligada: expirada, descartada, nada muda", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    await mp.ligar(empresa, conta, credencialDeTeste({ mpUsuario: "111" }));
    const aut = await autorizar(empresa, { conta, sessao, mpUsuario: "222" });
    await vencerChaveDaEspera(a, empresa, aut.pedido, -1);
    const antes = await fotoConexoes(empresa);

    expect(await confirmar(empresa, conta, sessao, aut.pedido)).toEqual({ tipo: "expirada" });

    const linha = await linhaDaAutorizacao(empresa, aut.pedido);
    expect(linha.desfecho).toBe("descartada");
    expect(linha.acesso).toBeNull();
    expect(await fotoConexoes(empresa)).toEqual(antes);
  });

  it("A21b. resta menos de 1 s de chave: igual a A21 (0 segundo inteiro não serve)", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    await mp.ligar(empresa, conta, credencialDeTeste({ mpUsuario: "111" }));
    const aut = await autorizar(empresa, { conta, sessao, mpUsuario: "222" });
    await vencerChaveDaEspera(a, empresa, aut.pedido, 0.9);
    const antes = await fotoConexoes(empresa);

    expect(await confirmar(empresa, conta, sessao, aut.pedido)).toEqual({ tipo: "expirada" });

    expect((await linhaDaAutorizacao(empresa, aut.pedido)).desfecho).toBe("descartada");
    expect(await fotoConexoes(empresa)).toEqual(antes);
  });

  it("A23. espera de outro ambiente: expirada, a linha e as conexões iguais; no ambiente certo, ligada; de novo no outro, expirada", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    await mp.ligar(empresa, conta, credencialDeTeste({ mpUsuario: "111" }));
    const aut = await autorizar(empresa, { conta, sessao, mpUsuario: "222" });
    const conexoesAntes = await fotoConexoes(empresa);
    const linhaAntes = await linhaDaAutorizacao(empresa, aut.pedido);

    expect(await confirmar(empresa, conta, sessao, aut.pedido, "teste")).toEqual({
      tipo: "expirada",
    });
    expect(await fotoConexoes(empresa)).toEqual(conexoesAntes);
    expect(await linhaDaAutorizacao(empresa, aut.pedido)).toEqual(linhaAntes);
    expect(linhaAntes.acesso).not.toBeNull();

    expect(await confirmar(empresa, conta, sessao, aut.pedido)).toMatchObject({ tipo: "ligada" });
    expect(await confirmar(empresa, conta, sessao, aut.pedido, "teste")).toEqual({
      tipo: "expirada",
    });
    expect(await confirmar(empresa, conta, sessao, aut.pedido)).toEqual({ tipo: "ja_confirmada" });
  });

  it("A24. espera com chaves que não decifram: erro_interno, nunca expirada; nada muda", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    await mp.ligar(empresa, conta, credencialDeTeste({ mpUsuario: "111" }));
    const pedido = await autorizacaoNoPasso(a, empresa, conta, "autorizada");
    const [dona] = await donoQuery<{ sessao_hash: Buffer }>(
      a,
      "SELECT sessao_hash FROM public.mp_autorizacoes WHERE id = $1",
      [pedido],
      empresa,
    );
    const conexoesAntes = await fotoConexoes(empresa);
    const linhaAntes = await linhaDaAutorizacao(empresa, pedido);

    await expect(
      confirmar(empresa, conta, naoNulo(dona?.sessao_hash), pedido),
    ).rejects.toMatchObject({ codigo: "erro_interno" });
    expect(await fotoConexoes(empresa)).toEqual(conexoesAntes);
    expect(await linhaDaAutorizacao(empresa, pedido)).toEqual(linhaAntes);
  });

  it.each<[string, { code: string; constraint?: string }]>([
    ["23514 de outro constraint", { code: "23514", constraint: "mp_conexoes_rotulo_cifrado" }],
    ["23514 sem constraint (o gatilho)", { code: "23514" }],
    [
      "outro código com o constraint do prazo",
      { code: "23505", constraint: "mp_autorizacoes_confirmar_no_prazo" },
    ],
  ])(
    "A25. o banco recusa a confirmação com %s: erro_interno, nunca expirada",
    async (_caso, dados) => {
      const empresa = await semearEmpresa(a);
      const conta = await novaConta(a);
      const falha: ComEmpresa = () => Promise.reject(Object.assign(new Error("recusado"), dados));
      const comFalha = criarMpConexoes({ comEmpresa: falha, cofre });

      await expect(
        comFalha.confirmarAutorizada(empresa, {
          contaId: conta,
          sessaoHash: sessaoDeTeste(),
          pedido: "019b0000-0000-7000-8000-000000000001",
          ambiente: "producao",
        }),
      ).rejects.toMatchObject({ codigo: "erro_interno" });
    },
  );

  it("A25b. o banco recusa com o constraint do prazo: expirada (a referência dos casos da A25)", async () => {
    const empresa = await semearEmpresa(a);
    const falha: ComEmpresa = () =>
      Promise.reject(
        Object.assign(new Error("recusado"), {
          code: "23514",
          constraint: "mp_autorizacoes_confirmar_no_prazo",
        }),
      );
    const comFalha = criarMpConexoes({ comEmpresa: falha, cofre });

    expect(
      await comFalha.confirmarAutorizada(empresa, {
        contaId: await novaConta(a),
        sessaoHash: sessaoDeTeste(),
        pedido: "019b0000-0000-7000-8000-000000000001",
        ambiente: "producao",
      }),
    ).toEqual({ tipo: "expirada" });
  });
});

describe("V. vencer a espera (tarefa do laço)", () => {
  it("A7. antes do prazo, faltando 60 s e com o prazo passado; de novo; de outra empresa", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const aut = await autorizar(empresa, { conta, sessao });

    expect(await mp.vencerAutorizada(empresa, aut.pedido)).toBe(false);
    expect((await linhaDaAutorizacao(empresa, aut.pedido)).acesso).not.toBeNull();

    await recuarEspera(a, empresa, aut.pedido, 840);
    expect(await mp.vencerAutorizada(empresa, aut.pedido)).toBe(false);
    expect((await linhaDaAutorizacao(empresa, aut.pedido)).acesso).not.toBeNull();

    await recuarEspera(a, empresa, aut.pedido, 120);
    expect(await mp.vencerAutorizada(empresa, aut.pedido)).toBe(true);
    const vencida = await linhaDaAutorizacao(empresa, aut.pedido);
    expect(vencida.desfecho).toBe("vencida");
    expect(vencida.acesso).toBeNull();
    expect(vencida.renovacao).toBeNull();
    expect(vencida.conta_rotulo).toBeNull();

    expect(await mp.vencerAutorizada(empresa, aut.pedido)).toBe(false);

    const outra = await semearEmpresa(a);
    const deOutra = await autorizar(outra, { conta, sessao: sessaoDeTeste() });
    await recuarEspera(a, outra, deOutra.pedido, 960);
    expect(await mp.vencerAutorizada(empresa, deOutra.pedido)).toBe(false);
    expect((await linhaDaAutorizacao(outra, deOutra.pedido)).acesso).not.toBeNull();
  });

  it("A7b. vencer um pedido já substituído, com outra espera da mesma pessoa vencida: false, e a vencida segue", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const substituida = await autorizar(empresa, { conta, sessao, mpUsuario: "111" });
    const viva = await autorizar(empresa, { conta, sessao, mpUsuario: "222" });
    await recuarEspera(a, empresa, viva.pedido, 960);

    expect(await mp.vencerAutorizada(empresa, substituida.pedido)).toBe(false);
    expect((await linhaDaAutorizacao(empresa, viva.pedido)).acesso).not.toBeNull();
  });
});

describe("D. descartar a conta mostrada", () => {
  it("D1. só a certa descarta; as outras, não; depois do prazo, a certa ainda descarta", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const aut = await autorizar(empresa, { conta, sessao });

    expect(await descartar(empresa, conta, sessaoDeTeste(), aut.pedido)).toBe(false);
    expect(await descartar(empresa, await novaConta(a), sessao, aut.pedido)).toBe(false);
    expect(await descartar(await semearEmpresa(a), conta, sessao, aut.pedido)).toBe(false);
    expect(await descartar(empresa, conta, sessao, "abc")).toBe(false);
    expect((await linhaDaAutorizacao(empresa, aut.pedido)).acesso).not.toBeNull();

    expect(await descartar(empresa, conta, sessao, aut.pedido)).toBe(true);
    const descartada = await linhaDaAutorizacao(empresa, aut.pedido);
    expect(descartada.desfecho).toBe("descartada");
    expect(descartada.acesso).toBeNull();
    expect(descartada.renovacao).toBeNull();
    expect(await descartar(empresa, conta, sessao, aut.pedido)).toBe(false);

    const outra = await autorizar(empresa, { conta, sessao });
    await recuarEspera(a, empresa, outra.pedido, 960);
    expect(await descartar(empresa, conta, sessao, outra.pedido)).toBe(true);
  });

  it("D1b. descartar um pedido já substituído, com outra espera viva da mesma pessoa: false, e a viva segue", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const substituida = await autorizar(empresa, { conta, sessao, mpUsuario: "111" });
    const viva = await autorizar(empresa, { conta, sessao, mpUsuario: "222" });

    expect(await descartar(empresa, conta, sessao, substituida.pedido)).toBe(false);
    expect(await pendenciaDe(empresa, conta, sessao)).toMatchObject({ pedido: viva.pedido });
  });

  it("D2. descartar com a 111 ligada: nada muda nas conexões", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    await mp.ligar(empresa, conta, credencialDeTeste({ mpUsuario: "111" }));
    const aut = await autorizar(empresa, { conta, sessao, mpUsuario: "222" });
    const antes = await fotoConexoes(empresa);

    expect(await descartar(empresa, conta, sessao, aut.pedido)).toBe(true);
    expect(await fotoConexoes(empresa)).toEqual(antes);
  });
});

describe("S. a situação com o nome e a validade", () => {
  it("S1. depois de confirmar com nome: rótulo igual, expiraEm igual ao banco, ligadaEm igual", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const aut = await autorizar(empresa, {
      conta,
      sessao,
      mpUsuario: "222",
      rotulo: "Maria Souza",
    });
    await confirmar(empresa, conta, sessao, aut.pedido);

    const situacao = naoNulo(await mp.situacao(empresa));
    expect(situacao.rotulo).toBe("Maria Souza");
    const [conexao] = await fotoConexoes(empresa);
    const chaveNoBanco = naoNulo(conexao?.expira_em ?? null);
    expect(situacao.expiraEm?.getTime()).toBe(chaveNoBanco.getTime());
    expect(situacao.ligadaEm.getTime()).toBe(naoNulo(conexao?.ligada_em ?? null).getTime());
  });

  it("S2. conexão ligada direto (sem nome) e conexão sem chave: rótulo null; sem chave, expiraEm null", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    await mp.ligar(empresa, conta, credencialDeTeste({ mpUsuario: "111" }));
    const direta = naoNulo(await mp.situacao(empresa));
    expect(direta.rotulo).toBeNull();
    const [conexao] = await fotoConexoes(empresa);
    expect(direta.expiraEm?.getTime()).toBe(naoNulo(conexao?.expira_em ?? null).getTime());

    const mundo = await mundoPagamento(a, {});
    const semChave = naoNulo(await mp.situacao(mundo.empresa));
    expect(semChave.rotulo).toBeNull();
    expect(semChave.expiraEm).toBeNull();
  });

  it("S3. 222 com nome; autorizada de novo sem nome e confirmada: mantém o nome; com nome novo, troca", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const primeira = await autorizar(empresa, { conta, sessao, mpUsuario: "222", rotulo: "Maria" });
    await confirmar(empresa, conta, sessao, primeira.pedido);
    expect((await mp.situacao(empresa))?.rotulo).toBe("Maria");

    const semNome = await autorizar(empresa, { conta, sessao, mpUsuario: "222", rotulo: null });
    await confirmar(empresa, conta, sessao, semNome.pedido);
    expect((await mp.situacao(empresa))?.rotulo).toBe("Maria");

    const comNomeNovo = await autorizar(empresa, {
      conta,
      sessao,
      mpUsuario: "222",
      rotulo: "Maria Nova",
    });
    await confirmar(empresa, conta, sessao, comNomeNovo.pedido);
    expect((await mp.situacao(empresa))?.rotulo).toBe("Maria Nova");
  });

  it("S4. 222 com nome; confirmar 333 sem nome: a situação da 333 não herda o nome", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const primeira = await autorizar(empresa, { conta, sessao, mpUsuario: "222", rotulo: "Maria" });
    await confirmar(empresa, conta, sessao, primeira.pedido);

    const outra = await autorizar(empresa, { conta, sessao, mpUsuario: "333", rotulo: null });
    await confirmar(empresa, conta, sessao, outra.pedido);

    const situacao = naoNulo(await mp.situacao(empresa));
    expect(situacao.mpUsuario).toBe("333");
    expect(situacao.rotulo).toBeNull();
  });

  it.each([
    ["1 letra (34 bytes cifrados)", "M"],
    ["120 emojis (513 bytes cifrados)", "\u{1F600}".repeat(120)],
  ])("S5. nome de %s: guardado, mostrado, confirmado e lido igual", async (_caso, rotulo) => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const aut = await autorizar(empresa, { conta, sessao, mpUsuario: "222", rotulo });
    expect((await pendenciaDe(empresa, conta, sessao))?.rotulo).toBe(rotulo);

    expect(await confirmar(empresa, conta, sessao, aut.pedido)).toMatchObject({ tipo: "ligada" });
    expect((await mp.situacao(empresa))?.rotulo).toBe(rotulo);
  });
});

/** Um valor que começa como cifra (byte 0x01) e não decifra: 40 bytes aleatórios depois do formato. */
function valorIlegivel(): Buffer {
  return Buffer.concat([Buffer.from([0x01]), randomBytes(40)]);
}

/** Como dono, com o gatilho de transição desligado na mesma transação: grava o valor ilegível. */
async function corromperEspera(
  empresa: EmpresaId,
  pedido: string,
  coluna: "conta_rotulo" | "acesso" | "renovacao",
): Promise<void> {
  await comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    await c.query("ALTER TABLE public.mp_autorizacoes DISABLE TRIGGER mp_autorizacoes_2_transicao");
    await c.query(
      `UPDATE public.mp_autorizacoes SET ${coluna} = $3 WHERE empresa_id = $1 AND id = $2`,
      [empresa, pedido, valorIlegivel()],
    );
    await c.query("ALTER TABLE public.mp_autorizacoes ENABLE TRIGGER mp_autorizacoes_2_transicao");
  });
}

/** Como dono, com o gatilho de transição desligado: o nome da conexão ligada fica ilegível. */
async function corromperRotuloDaConexao(empresa: EmpresaId, conexaoId: string): Promise<void> {
  await comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    await c.query("ALTER TABLE public.mp_conexoes DISABLE TRIGGER mp_conexoes_1_transicao");
    await c.query("UPDATE public.mp_conexoes SET rotulo = $3 WHERE empresa_id = $1 AND id = $2", [
      empresa,
      conexaoId,
      valorIlegivel(),
    ]);
    await c.query("ALTER TABLE public.mp_conexoes ENABLE TRIGGER mp_conexoes_1_transicao");
  });
}

/** Um cofre cujo cifrador lança `Error` comum (não `ErroCifra`) ao decifrar o nome da espera. */
function cofreQueFalhaNoNome(): Cofre {
  return {
    daEmpresa: async (empresa) => {
      const real = await cofre.daEmpresa(empresa);
      return {
        versaoAtual: real.versaoAtual,
        cifrar: (campo, texto) => real.cifrar(campo, texto),
        decifrar: (campo, valor) => {
          if (campo === "mp_autorizacoes.conta_rotulo") {
            throw new Error("falha qualquer");
          }
          return real.decifrar(campo, valor);
        },
        indiceTelefone: (e164) => real.indiceTelefone(e164),
      };
    },
    esquecer: () => {},
    limpar: () => {},
  };
}

describe("RI. nome que não decifra vira sem nome; chave que não decifra falha", () => {
  it("RI1. mp_conexoes.rotulo ilegível: a situação devolve a conta, com o número e rotulo nulo", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const { conexaoId } = await mp.ligar(empresa, conta, credencialDeTeste({ mpUsuario: "111" }));
    await corromperRotuloDaConexao(empresa, conexaoId);

    expect(await mp.situacao(empresa)).toMatchObject({ mpUsuario: "111", rotulo: null });
  });

  it("RI2. conta_rotulo ilegível na espera: pendenciaDaSessao devolve a espera com rotulo nulo", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const aut = await autorizar(empresa, { conta, sessao, mpUsuario: "222", rotulo: "Maria" });
    await corromperEspera(empresa, aut.pedido, "conta_rotulo");

    expect(await pendenciaDe(empresa, conta, sessao)).toMatchObject({
      pedido: aut.pedido,
      mpUsuario: "222",
      rotulo: null,
    });
  });

  it("RI3. confirmar com conta_rotulo ilegível: conta nova fica sem nome; mesma conta já com nome mantém o nome", async () => {
    // Conta nova: ligada, sem nome.
    const nova = await semearEmpresa(a);
    const contaNova = await novaConta(a);
    const sessaoNova = sessaoDeTeste();
    const espera = await autorizar(nova, {
      conta: contaNova,
      sessao: sessaoNova,
      mpUsuario: "222",
      rotulo: "Maria",
    });
    await corromperEspera(nova, espera.pedido, "conta_rotulo");
    expect(await confirmar(nova, contaNova, sessaoNova, espera.pedido)).toMatchObject({
      tipo: "ligada",
    });
    expect(await mp.situacao(nova)).toMatchObject({ mpUsuario: "222", rotulo: null });

    // Mesma conta já com nome: ligada, e o nome antigo segue.
    const mesma = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const primeira = await autorizar(mesma, { conta, sessao, mpUsuario: "111", rotulo: "Ana" });
    expect(await confirmar(mesma, conta, sessao, primeira.pedido)).toMatchObject({
      tipo: "ligada",
    });
    const segunda = await autorizar(mesma, { conta, sessao, mpUsuario: "111", rotulo: "Outro" });
    await corromperEspera(mesma, segunda.pedido, "conta_rotulo");
    expect(await confirmar(mesma, conta, sessao, segunda.pedido)).toMatchObject({ tipo: "ligada" });
    expect(await mp.situacao(mesma)).toMatchObject({ mpUsuario: "111", rotulo: "Ana" });
  });

  it("RI4. acesso ilegível na espera, nome bom: confirmar lança erro_interno; nada em mp_conexoes; a espera segue", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const aut = await autorizar(empresa, { conta, sessao, mpUsuario: "222", rotulo: "Maria" });
    await corromperEspera(empresa, aut.pedido, "acesso");
    const conexoesAntes = await fotoConexoes(empresa);

    await expect(confirmar(empresa, conta, sessao, aut.pedido)).rejects.toMatchObject({
      codigo: "erro_interno",
    });
    expect(await fotoConexoes(empresa)).toEqual(conexoesAntes);
    expect(await contar(empresa, "FROM public.mp_conexoes")).toBe(0);
    expect((await pendenciaDe(empresa, conta, sessao))?.pedido).toBe(aut.pedido);
  });

  it("RI4b. renovação ilegível na espera (acesso legível): confirmar lança erro_interno; nada em mp_conexoes; a espera segue", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const aut = await autorizar(empresa, { conta, sessao, mpUsuario: "222", rotulo: "Maria" });
    await corromperEspera(empresa, aut.pedido, "renovacao");
    const conexoesAntes = await fotoConexoes(empresa);

    await expect(confirmar(empresa, conta, sessao, aut.pedido)).rejects.toMatchObject({
      codigo: "erro_interno",
    });
    expect(await fotoConexoes(empresa)).toEqual(conexoesAntes);
    expect(await contar(empresa, "FROM public.mp_conexoes")).toBe(0);
    expect((await pendenciaDe(empresa, conta, sessao))?.pedido).toBe(aut.pedido);
  });

  it("RI5. cifrador que lança Error comum ao decifrar o nome: erro_interno, nunca sem nome", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    await autorizar(empresa, { conta, sessao, mpUsuario: "222", rotulo: "Maria" });
    const comFalha = criarMpConexoes({ comEmpresa: a.comEmpresa, cofre: cofreQueFalhaNoNome() });

    await expect(
      comFalha.pendenciaDaSessao(empresa, { contaId: conta, sessaoHash: sessao }),
    ).rejects.toMatchObject({ codigo: "erro_interno" });
  });
});
