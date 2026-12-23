import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Cofre } from "../src/db/chaves.ts";
import { criarConferencias } from "../src/db/conferencias.ts";
import { criarDevolucoes } from "../src/db/devolucoes.ts";
import { criarMpConexoes, type MpConexoes } from "../src/db/mp-conexoes.ts";
import { criarPagamentos } from "../src/db/pagamentos.ts";
import { ATOR_LINK_PUBLICO, ATOR_PAGAMENTO, ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { gerarCodigoLink, gerarToken, sha256 } from "../src/seguranca/token.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  semearEmpresa,
  sp,
} from "./ajudantes/agenda.ts";
import { fone } from "./ajudantes/link-marcacao.ts";
import {
  chaveVenceEm,
  cofreDeTeste,
  comConexao,
  credencialDeTeste,
  novaConta,
  semearDevolucao,
  sessaoDeTeste,
  vencerApagar,
} from "./ajudantes/mercado-pago-banco.ts";
import {
  aprovado,
  donoQuery,
  type Mundo,
  mundoPagamento,
  RECEBEDOR_TESTE,
  semearReserva,
} from "./ajudantes/pagamento.ts";

/**
 * Conexão com a conta do Mercado Pago no banco (fatia B1, PR B, etapa 1): autorização de uso único,
 * ligar e trocar conta, chaves cifradas, o laço de renovação e a remoção da chave. Banco de verdade;
 * o MP não é chamado (as credenciais são inventadas).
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

/** O código SQLSTATE de um erro (ou `undefined` se a promessa cumpriu). Sem ler a mensagem. */
async function codigoDe(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (erro) {
    const causa = (erro as { cause?: { code?: string } }).cause;
    return causa?.code ?? (erro as { code?: string }).code;
  }
}

/** Uma autorização já vencida, semeada como dono (o app não consegue criar uma assim). */
async function autorizacaoVencida(
  empresa: EmpresaId,
  conta: ContaId,
  sessao: Buffer,
): Promise<string> {
  const estado = gerarCodigoLink();
  const verificador = (await cofre.daEmpresa(empresa)).cifrar(
    "mp_autorizacoes.verificador",
    gerarToken(),
  );
  await comoDonoAtor(a.dono, empresa, conta, (c) =>
    c.query(
      `INSERT INTO public.mp_autorizacoes
         (empresa_id, conta_id, estado_hash, sessao_hash, verificador, criado_em, expira_em)
       VALUES ($1, $2, $3, $4, $5, now() - interval '20 minutes', now() - interval '10 minutes')`,
      [empresa, conta, sha256(estado), sessao, verificador],
    ),
  );
  return estado;
}

/** Uma consulta como dono, na empresa, devolvendo a primeira linha (`undefined` se vazia). */
async function sqlDono<T extends Record<string, unknown>>(
  empresa: EmpresaId,
  texto: string,
  valores: unknown[],
): Promise<T | undefined> {
  const { rows } = await comoDonoAtor(a.dono, empresa, a.ator, (c) => c.query<T>(texto, valores));
  return rows[0];
}

/** O id da conexão de uma conta, como o banco a vê (dono). */
async function conexoesDoBanco(
  empresa: EmpresaId,
): Promise<{ id: string; mp_usuario: string; estado: string }[]> {
  const { rows } = await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query<{ id: string; mp_usuario: string; estado: string }>(
      "SELECT id, mp_usuario, estado FROM public.mp_conexoes WHERE empresa_id = $1 ORDER BY id",
      [empresa],
    ),
  );
  return rows;
}

describe("CX1. autorização de uso único", () => {
  it("consome uma vez, e só com tudo certo", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();

    const aut = await mp.iniciarAutorizacao(empresa, { contaId: conta, sessaoHash: sessao });
    const prazo = await sqlDono<{ dez: boolean }>(
      empresa,
      "SELECT expira_em - criado_em = interval '10 minutes' AS dez FROM public.mp_autorizacoes LIMIT 1",
      [],
    );
    expect(prazo?.dez).toBe(true);
    const ok = await mp.consumirAutorizacao(empresa, {
      contaId: conta,
      sessaoHash: sessao,
      estado: aut.estado,
    });
    expect(ok).toEqual({ verificador: aut.verificador });

    // Segunda vez: já usada.
    expect(
      await mp.consumirAutorizacao(empresa, {
        contaId: conta,
        sessaoHash: sessao,
        estado: aut.estado,
      }),
    ).toBeNull();

    // Estado de outra tentativa (formato certo, mas não é esta linha).
    const outra = await mp.iniciarAutorizacao(empresa, { contaId: conta, sessaoHash: sessao });
    expect(
      await mp.consumirAutorizacao(empresa, {
        contaId: conta,
        sessaoHash: sessao,
        estado: gerarCodigoLink(),
      }),
    ).toBeNull();

    // Outra sessão.
    expect(
      await mp.consumirAutorizacao(empresa, {
        contaId: conta,
        sessaoHash: sessaoDeTeste(),
        estado: outra.estado,
      }),
    ).toBeNull();

    // Outra conta.
    expect(
      await mp.consumirAutorizacao(empresa, {
        contaId: await novaConta(a),
        sessaoHash: sessao,
        estado: outra.estado,
      }),
    ).toBeNull();

    // Outra empresa.
    const outraEmpresa = await semearEmpresa(a);
    expect(
      await mp.consumirAutorizacao(outraEmpresa, {
        contaId: conta,
        sessaoHash: sessao,
        estado: outra.estado,
      }),
    ).toBeNull();

    // Formato errado: nem chega ao banco.
    expect(
      await mp.consumirAutorizacao(empresa, {
        contaId: conta,
        sessaoHash: sessao,
        estado: "curto",
      }),
    ).toBeNull();
  });

  it("vencida não consome; e dez consumos em paralelo, só um vence", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();

    const estadoVencido = await autorizacaoVencida(empresa, conta, sessao);
    expect(
      await mp.consumirAutorizacao(empresa, {
        contaId: conta,
        sessaoHash: sessao,
        estado: estadoVencido,
      }),
    ).toBeNull();

    const aut = await mp.iniciarAutorizacao(empresa, { contaId: conta, sessaoHash: sessao });
    const resultados = await Promise.all(
      Array.from({ length: 10 }, () =>
        mp.consumirAutorizacao(empresa, { contaId: conta, sessaoHash: sessao, estado: aut.estado }),
      ),
    );
    expect(resultados.filter((r) => r !== null)).toHaveLength(1);
  });
});

describe("CX2. SQL direto em mp_autorizacoes", () => {
  it("atores de sistema não inserem, ninguém volta uso a nulo, apaga ou vê outra empresa", async () => {
    const empresa = await semearEmpresa(a);
    const outra = await semearEmpresa(a);
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const aut = await mp.iniciarAutorizacao(empresa, { contaId: conta, sessaoHash: sessao });
    const verificador = (await cofre.daEmpresa(empresa)).cifrar(
      "mp_autorizacoes.verificador",
      gerarToken(),
    );
    const insereComo = (ator: ContaId) =>
      a.comEmpresa(
        empresa,
        (tx) =>
          tx.query(
            `INSERT INTO public.mp_autorizacoes
               (empresa_id, conta_id, estado_hash, sessao_hash, verificador, expira_em)
             VALUES ($1, $2, $3, $4, $5, now() + interval '5 minutes')`,
            [empresa, ator, sha256(gerarCodigoLink()), sessao, verificador],
          ),
        { atorId: ator },
      );

    expect(await codigoDe(insereComo(ATOR_LINK_PUBLICO))).toBe("42501");
    expect(await codigoDe(insereComo(ATOR_SECRETARIA))).toBe("42501");
    expect(await codigoDe(insereComo(ATOR_PAGAMENTO))).toBe("42501");

    // Consome de verdade e tenta voltar o uso a nulo.
    await mp.consumirAutorizacao(empresa, {
      contaId: conta,
      sessaoHash: sessao,
      estado: aut.estado,
    });
    const volta = (ator: ContaId) =>
      a.comEmpresa(
        empresa,
        (tx) =>
          tx.query("UPDATE public.mp_autorizacoes SET usada_em = NULL WHERE empresa_id = $1", [
            empresa,
          ]),
        { atorId: ator },
      );
    expect(await codigoDe(volta(conta))).toBe("23514");

    // Uso de novo numa linha já usada.
    const usaDeNovo = await codigoDe(
      a.comEmpresa(
        empresa,
        (tx) =>
          tx.query(
            "UPDATE public.mp_autorizacoes SET usada_em = clock_timestamp() WHERE empresa_id = $1",
            [empresa],
          ),
        { atorId: conta },
      ),
    );
    expect(usaDeNovo).toBe("23514");

    const apaga = a.comEmpresa(
      empresa,
      (tx) => tx.query("DELETE FROM public.mp_autorizacoes WHERE empresa_id = $1", [empresa]),
      { atorId: conta },
    );
    expect(await codigoDe(apaga)).toBe("42501");

    // A outra empresa não lê nem grava.
    const lidas = await a.comEmpresa(
      outra,
      (tx) => tx.query("SELECT id FROM public.mp_autorizacoes WHERE empresa_id = $1", [empresa]),
      { atorId: conta },
    );
    expect(lidas.rows).toHaveLength(0);
    const gravadas = await a.comEmpresa(
      outra,
      (tx) =>
        tx.query("UPDATE public.mp_autorizacoes SET usada_em = now() WHERE empresa_id = $1", [
          empresa,
        ]),
      { atorId: conta },
    );
    expect(gravadas.rowCount).toBe(0);

    // Conta diferente no INSERT (o ator é conta, a linha diz outra).
    const outraConta = await novaConta(a);
    expect(
      await codigoDe(
        a.comEmpresa(
          empresa,
          (tx) =>
            tx.query(
              `INSERT INTO public.mp_autorizacoes
                 (empresa_id, conta_id, estado_hash, sessao_hash, verificador, expira_em)
               VALUES ($1, $2, $3, $4, $5, now() + interval '5 minutes')`,
              [empresa, outraConta, sha256(gerarCodigoLink()), sessao, verificador],
            ),
          { atorId: conta },
        ),
      ),
    ).toBe("23514");

    // Uso de uma linha vencida, com SQL direto (o gatilho confere o prazo, não só o WHERE).
    await autorizacaoVencida(empresa, conta, sessao);
    const vencida = await sqlDono<{ id: string }>(
      empresa,
      "SELECT id FROM public.mp_autorizacoes WHERE expira_em < now() LIMIT 1",
      [],
    );
    expect(
      await codigoDe(
        a.comEmpresa(
          empresa,
          (tx) =>
            tx.query(
              "UPDATE public.mp_autorizacoes SET usada_em = clock_timestamp() WHERE id = $1",
              [vencida?.id],
            ),
          { atorId: conta },
        ),
      ),
    ).toBe("23514");

    // O prazo máximo é de 10 minutos (o CHECK, como dono, recusa 11).
    expect(
      await codigoDe(
        comoDonoAtor(a.dono, empresa, a.ator, (c) =>
          c.query(
            `INSERT INTO public.mp_autorizacoes
               (empresa_id, conta_id, estado_hash, sessao_hash, verificador, criado_em, expira_em)
             VALUES ($1, $2, $3, $4, $5, now(), now() + interval '11 minutes')`,
            [empresa, conta, sha256(gerarCodigoLink()), sessao, verificador],
          ),
        ),
      ),
    ).toBe("23514");
    expect(
      await codigoDe(
        a.comEmpresa(
          outra,
          (tx) =>
            tx.query(
              `INSERT INTO public.mp_autorizacoes
                 (empresa_id, conta_id, estado_hash, sessao_hash, verificador, expira_em)
               VALUES ($1, $2, $3, $4, $5, now() + interval '5 minutes')`,
              [empresa, conta, sha256(gerarCodigoLink()), sessao, verificador],
            ),
          { atorId: conta },
        ),
      ),
    ).toBe("42501");
  });
});

describe("CX3. ligar e trocar de conta", () => {
  it("a mesma conta é sempre a mesma linha, e a outra conta sai encerrando", async () => {
    const empresa = await semearEmpresa(a);
    const contaA = await novaConta(a);
    const contaB = await novaConta(a);
    const credA = credencialDeTeste({ mpUsuario: "1111111111" });
    const credB = credencialDeTeste({ mpUsuario: "2222222222" });

    const l1 = await mp.ligar(empresa, contaA, credA);
    const l2 = await mp.ligar(empresa, contaA, credencialDeTeste({ mpUsuario: "1111111111" }));
    const l3 = await mp.ligar(empresa, contaB, credB);
    const l4 = await mp.ligar(empresa, contaA, credencialDeTeste({ mpUsuario: "1111111111" }));

    expect(l1.trocou).toBe(false);
    expect(l2.trocou).toBe(false);
    expect(l2.conexaoId).toBe(l1.conexaoId);
    expect(l4.conexaoId).toBe(l1.conexaoId);
    expect(l3.trocou).toBe(true);
    expect(l4.trocou).toBe(true);

    const linhas = await conexoesDoBanco(empresa);
    expect(linhas.filter((l) => l.estado === "ligada")).toHaveLength(1);
    expect(linhas.find((l) => l.mp_usuario === "2222222222")?.estado).toBe("encerrando");
    // A conta que saiu guarda a chave por 30 dias (DIAS_GUARDA_CHAVE).
    const guarda = await sqlDono<{ dias: number }>(
      empresa,
      `SELECT extract(epoch FROM (apagar_chave_em - clock_timestamp())) / 86400 AS dias
         FROM public.mp_conexoes WHERE mp_usuario = '2222222222' AND estado = 'encerrando'`,
      [],
    );
    expect(Number(guarda?.dias)).toBeGreaterThan(29.99);
    expect(Number(guarda?.dias)).toBeLessThan(30.01);
    const chaveA = await mp.chave(empresa, l1.conexaoId);
    expect(chaveA?.versao).toBe(3);
  });
});

describe("CX4. dois ligar de contas diferentes em paralelo", () => {
  it("vinte vezes: sempre uma ligada e nenhum erro", async () => {
    const empresa = await semearEmpresa(a);
    const contaA = await novaConta(a);
    const contaB = await novaConta(a);
    for (let rodada = 0; rodada < 20; rodada += 1) {
      const resultados = await Promise.allSettled([
        mp.ligar(empresa, contaA, credencialDeTeste({ mpUsuario: "1111111111" })),
        mp.ligar(empresa, contaB, credencialDeTeste({ mpUsuario: "2222222222" })),
      ]);
      expect(resultados.every((r) => r.status === "fulfilled")).toBe(true);
      const ligadas = (await conexoesDoBanco(empresa)).filter((l) => l.estado === "ligada");
      expect(ligadas).toHaveLength(1);
    }
  });
});

describe("CX5. a chave nunca aparece em claro", () => {
  it("o banco lido como dono não mostra o acesso nem a renovação; o cofre devolve o certo", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const cred = credencialDeTeste({ mpUsuario: "3333333333" });
    const { conexaoId } = await mp.ligar(empresa, conta, cred);

    const colunas = await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
      c.query<{ t: string; acesso: Buffer | null; renovacao: Buffer | null }>(
        `SELECT row_to_json(m)::text AS t, m.acesso, m.renovacao
           FROM public.mp_chaves m WHERE m.empresa_id = $1`,
        [empresa],
      ),
    );
    expect(colunas.rows).toHaveLength(1);
    const linha = colunas.rows[0];
    expect(linha).toBeDefined();
    if (linha === undefined) {
      return;
    }
    expect(linha.t.includes(cred.acesso)).toBe(false);
    expect(linha.t.includes(cred.renovacao)).toBe(false);
    expect(linha.acesso?.includes(Buffer.from(cred.acesso))).toBe(false);
    expect(linha.renovacao?.includes(Buffer.from(cred.renovacao))).toBe(false);

    const auditoria = await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
      c.query<{ t: string }>("SELECT to_jsonb(x)::text AS t FROM public.auditoria x"),
    );
    for (const l of auditoria.rows) {
      expect(l.t.includes(cred.acesso)).toBe(false);
      expect(l.t.includes(cred.renovacao)).toBe(false);
    }

    const chave = await mp.chave(empresa, conexaoId);
    expect(chave?.acesso).toBe(cred.acesso);
  });
});

describe("CX6. renovação em paralelo", () => {
  it("uma reserva e uma ocupada; depois de gravar, a versão velha recebe versao_nova", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const { conexaoId } = await mp.ligar(empresa, conta, credencialDeTeste());

    const duas = await Promise.all([
      mp.reservarRenovacao(empresa, conexaoId, 1),
      mp.reservarRenovacao(empresa, conexaoId, 1),
    ]);
    const tipos = duas.map((r) => r.tipo).sort();
    expect(tipos).toEqual(["ocupada", "reservada"]);
    const reservada = duas.find((r) => r.tipo === "reservada");
    expect(reservada?.tipo).toBe("reservada");
    if (reservada?.tipo !== "reservada") {
      return;
    }

    const novaCred = credencialDeTeste();
    expect(
      await mp.gravarRenovacao(
        empresa,
        conexaoId,
        { versao: reservada.versao, reserva: reservada.reserva },
        novaCred,
      ),
    ).toBe(true);
    expect((await mp.reservarRenovacao(empresa, conexaoId, 1)).tipo).toBe("versao_nova");
    const chave = await mp.chave(empresa, conexaoId);
    expect(chave?.versao).toBe(2);
    expect(chave?.acesso).toBe(novaCred.acesso);
  });
});

describe("CX7. religar no meio de uma renovação", () => {
  it("a renovação velha e a recusa velha não valem; ficam as chaves novas e ligada", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const { conexaoId } = await mp.ligar(empresa, conta, credencialDeTeste());
    const reserva = await mp.reservarRenovacao(empresa, conexaoId, 1);
    expect(reserva.tipo).toBe("reservada");
    if (reserva.tipo !== "reservada") {
      return;
    }
    const religada = credencialDeTeste();
    await mp.ligar(empresa, conta, religada);

    expect(
      await mp.gravarRenovacao(
        empresa,
        conexaoId,
        { versao: reserva.versao, reserva: reserva.reserva },
        credencialDeTeste(),
      ),
    ).toBe(false);
    expect(await mp.marcarSemAcesso(empresa, conexaoId, reserva.versao)).toBe(false);

    const chave = await mp.chave(empresa, conexaoId);
    expect(chave?.acesso).toBe(religada.acesso);
    expect((await mp.situacao(empresa))?.estado).toBe("ligada");
    expect((await mp.situacao(empresa))?.conexaoId).toBe(conexaoId);
  });
});

describe("CX8. o laço só renova perto do vencimento", () => {
  it("chave a 31 dias: ainda não; a 29 dias: reservada", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const { conexaoId } = await mp.ligar(empresa, conta, credencialDeTeste());

    await chaveVenceEm(a, empresa, conexaoId, 31);
    expect((await mp.reservarRenovacao(empresa, conexaoId, null)).tipo).toBe("ainda_nao");

    await chaveVenceEm(a, empresa, conexaoId, 29);
    expect((await mp.reservarRenovacao(empresa, conexaoId, null)).tipo).toBe("reservada");
  });

  it("CX8b: a 30 dias e um minuto ainda não; a 30 dias menos um minuto, reservada", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const { conexaoId } = await mp.ligar(empresa, conta, credencialDeTeste());

    await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
      c.query(
        "UPDATE public.mp_chaves SET expira_em = clock_timestamp() + interval '30 days' + interval '1 minute' WHERE empresa_id = $1 AND conexao_id = $2",
        [empresa, conexaoId],
      ),
    );
    expect((await mp.reservarRenovacao(empresa, conexaoId, null)).tipo).toBe("ainda_nao");

    await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
      c.query(
        "UPDATE public.mp_chaves SET expira_em = clock_timestamp() + interval '30 days' - interval '1 minute' WHERE empresa_id = $1 AND conexao_id = $2",
        [empresa, conexaoId],
      ),
    );
    expect((await mp.reservarRenovacao(empresa, conexaoId, null)).tipo).toBe("reservada");
  });
});

describe("CX9. apagar a chave de uma conta encerrada", () => {
  it("adia com cobrança aberta e com devolução falha; apaga quando nada pende; depois, nada a fazer", async () => {
    // (a) cobrança aguardando: adia.
    const ma = await mundoPagamento(a);
    await semearReserva(a, ma, {
      inicio: sp(diaDeHoje(3), "10:00"),
      telefone: fone(1),
      checkout: true,
    });
    await mp.desligar(ma.empresa, a.ator);
    await vencerApagar(a, ma.empresa, ma.conexao);
    expect(await mp.apagarChave(ma.empresa, ma.conexao)).toBe("ainda_nao");

    // (b) devolução falhou (a cobrança já encerrada, para só a devolução pesar): adia.
    const mb = await mundoPagamento(a);
    const rb = await semearReserva(a, mb, { inicio: sp(diaDeHoje(3), "10:00"), telefone: fone(2) });
    await a.comEmpresa(
      mb.empresa,
      (tx) =>
        tx.query("UPDATE public.cobrancas SET estado = 'encerrada' WHERE id = $1", [rb.cobrancaId]),
      { atorId: ATOR_PAGAMENTO },
    );
    const { devolucaoId } = await semearDevolucao(a, mb.empresa, rb.cobrancaId);
    await a.comEmpresa(
      mb.empresa,
      (tx) =>
        tx.query("UPDATE public.devolucoes SET estado = 'falhou' WHERE id = $1", [devolucaoId]),
      { atorId: ATOR_PAGAMENTO },
    );
    await mp.desligar(mb.empresa, a.ator);
    await vencerApagar(a, mb.empresa, mb.conexao);
    expect(await mp.apagarChave(mb.empresa, mb.conexao)).toBe("ainda_nao");

    // (c) nada pendente: apaga. Depois, não há mais o que fazer.
    const mc = await mundoPagamento(a, { conexao: false });
    const contaC = await novaConta(a);
    const { conexaoId: conexaoC } = await mp.ligar(mc.empresa, contaC, credencialDeTeste());
    await mp.desligar(mc.empresa, contaC);
    await vencerApagar(a, mc.empresa, conexaoC);
    expect(await mp.apagarChave(mc.empresa, conexaoC)).toBe("apagada");
    expect(await mp.chave(mc.empresa, conexaoC)).toBeNull();
    const { rows } = await comoDonoAtor(a.dono, mc.empresa, a.ator, (c) =>
      c.query<{ estado: string; versao: number }>(
        "SELECT m.estado, c.versao FROM public.mp_conexoes m JOIN public.mp_chaves c ON c.conexao_id = m.id WHERE m.id = $1",
        [conexaoC],
      ),
    );
    expect(rows[0]).toEqual({ estado: "desligada", versao: 2 });
    const renovar = await comoDonoAtor(a.dono, mc.empresa, a.ator, (c) =>
      c.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM plataforma.tarefas_pagamento WHERE tarefa = 'renovar' AND id = $1",
        [conexaoC],
      ),
    );
    expect(renovar.rows[0]?.n).toBe(0);
    expect(await mp.apagarChave(mc.empresa, conexaoC)).toBe("nada_a_fazer");
  });
});

describe("CX10. conta sem acesso, depois religada", () => {
  it("a conferência, a devolução pendente e a falha voltam com a hora de agora; a falha vira pendente, rodada 1", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const conta = await novaConta(a);
    const { conexaoId } = await mp.ligar(m.empresa, conta, credencialDeTeste());
    const mundo = comConexao(m, conexaoId);
    const reserva = await semearReserva(a, mundo, {
      inicio: sp(diaDeHoje(3), "10:00"),
      telefone: fone(3),
      checkout: true,
    });

    // A conferência fica para daqui a uma hora, e há uma devolução pendente e outra falha.
    await a.comEmpresa(
      mundo.empresa,
      (tx) =>
        tx.query(
          "UPDATE public.cobrancas SET conferir_em = clock_timestamp() + interval '1 hour' WHERE id = $1",
          [reserva.cobrancaId],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    const pendente = await semearDevolucao(a, mundo.empresa, reserva.cobrancaId, 8000);
    const falha = await semearDevolucao(a, mundo.empresa, reserva.cobrancaId, 8000);
    await a.comEmpresa(
      mundo.empresa,
      (tx) =>
        tx.query(
          "UPDATE public.devolucoes SET proxima_em = clock_timestamp() + interval '1 hour' WHERE id = $1",
          [pendente.devolucaoId],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    await a.comEmpresa(
      mundo.empresa,
      (tx) =>
        tx.query("UPDATE public.devolucoes SET estado = 'falhou' WHERE id = $1", [
          falha.devolucaoId,
        ]),
      { atorId: ATOR_PAGAMENTO },
    );

    expect(await mp.marcarSemAcesso(mundo.empresa, conexaoId, 1)).toBe(true);
    expect((await mp.situacao(mundo.empresa))?.estado).toBe("sem_acesso");

    // Religar a mesma conta.
    await mp.ligar(mundo.empresa, conta, credencialDeTeste());

    const { rows } = await comoDonoAtor(a.dono, mundo.empresa, a.ator, (c) =>
      c.query<{
        conferir_ha_pouco: boolean;
        pendente_agora: boolean;
        falha_rodada: number | null;
        falha_estado: string;
      }>(
        `SELECT
           (SELECT co.conferir_em <= clock_timestamp()
                   AND co.conferir_em > clock_timestamp() - interval '1 minute'
              FROM public.cobrancas co WHERE co.id = $1) AS conferir_ha_pouco,
           (SELECT d.proxima_em <= clock_timestamp() AND d.proxima_em > clock_timestamp() - interval '1 minute'
              FROM public.devolucoes d WHERE d.id = $2) AS pendente_agora,
           (SELECT d.rodada FROM public.devolucoes d WHERE d.id = $3) AS falha_rodada,
           (SELECT d.estado FROM public.devolucoes d WHERE d.id = $3) AS falha_estado`,
        [reserva.cobrancaId, pendente.devolucaoId, falha.devolucaoId],
      ),
    );
    expect(rows[0]).toEqual({
      conferir_ha_pouco: true,
      pendente_agora: true,
      falha_rodada: 1,
      falha_estado: "pendente",
    });
  });
});

const HORAS_DE_TESTE = [9, 10, 11, 13, 14, 15, 16, 17];

describe("IM1. carga misturada", () => {
  it("cem rodadas de ligar, resolver, liberar, aviso, conferência e devolução, em paralelo: nenhum 40P01", async () => {
    const m = await mundoPagamento(a);
    const rodadas = 100;
    const reservas: {
      cobrancaId: string;
      agendamentoId: string;
      referencia: string;
      devolucaoId: string;
    }[] = [];
    for (let r = 0; r < rodadas; r += 1) {
      // Horas de funcionamento do padrão de teste (pausa de 12 às 13 h), 30 min cada.
      const hora = `${String(HORAS_DE_TESTE[r % HORAS_DE_TESTE.length]).padStart(2, "0")}:00`;
      const reserva = await semearReserva(a, m, {
        inicio: sp(diaDeHoje(3 + Math.floor(r / 8)), hora),
        telefone: fone(100 + r),
        checkout: true,
      });
      const { devolucaoId } = await semearDevolucao(a, m.empresa, reserva.cobrancaId);
      reservas.push({
        cobrancaId: reserva.cobrancaId,
        agendamentoId: reserva.agendamentoId,
        referencia: reserva.referencia,
        devolucaoId,
      });
    }

    const pagamentos = criarPagamentos({ comEmpresa: a.comEmpresa });
    const conferencias = criarConferencias({ comEmpresa: a.comEmpresa });
    const devolucoes = criarDevolucoes({ comEmpresa: a.comEmpresa });
    const contaX = await novaConta(a);
    const contaY = await novaConta(a);

    const contagem = { ligar: 0, resolvido: 0, fechada: 0, feita: 0, erros: 0 };
    const cod40P01: number[] = [];
    for (let r = 0; r < rodadas; r += 1) {
      const alvo = reservas[r];
      if (alvo === undefined) {
        continue;
      }
      const conta = r % 2 === 0 ? contaX : contaY;
      const cred = credencialDeTeste({ mpUsuario: r % 2 === 0 ? "1111111111" : "2222222222" });
      const resultados = await Promise.allSettled([
        mp.ligar(m.empresa, conta, cred),
        pagamentos.resolver(
          m.empresa,
          alvo.cobrancaId,
          aprovado(alvo.referencia, String(7_000_000 + r), 8000, { recebedor: RECEBEDOR_TESTE }),
        ),
        pagamentos.liberar(m.empresa, alvo.agendamentoId),
        conferencias.receberAviso(m.empresa, alvo.cobrancaId, String(8_000_000 + r)),
        devolucoes.reservar(m.empresa, alvo.devolucaoId),
      ]);
      for (const res of resultados) {
        if (res.status === "rejected") {
          contagem.erros += 1;
          const cause = (res.reason as { cause?: { code?: string } }).cause;
          if (cause?.code === "40P01") {
            cod40P01.push(r);
          }
        }
      }
      const [ligarR, resolverR, , avisoR, devolverR] = resultados;
      if (ligarR?.status === "fulfilled") contagem.ligar += 1;
      if (resolverR?.status === "fulfilled" && resolverR.value.efeito === "confirmado") {
        contagem.resolvido += 1;
      }
      // Devolução reservada: registra feita; conferência: reserva e fecha com sucesso.
      if (devolverR?.status === "fulfilled" && devolverR.value.tipo === "reservada") {
        const feita = await devolucoes.registrarFeita(m.empresa, devolverR.value.reserva, "123456");
        if (feita) contagem.feita += 1;
      }
      if (avisoR?.status === "fulfilled") {
        const reserva = await conferencias.reservar(m.empresa, alvo.cobrancaId);
        if (reserva.tipo === "reservada") {
          const fim = await conferencias.fecharComSucesso(m.empresa, reserva.reserva);
          if (fim === "fechada") contagem.fechada += 1;
        }
      }
    }

    expect(cod40P01).toEqual([]);
    expect(contagem.erros).toBe(0);
    // Mínimo de sucessos por operação (cada uma deve ter dado certo em quase todas as rodadas).
    expect(contagem.ligar).toBeGreaterThanOrEqual(rodadas);
    expect(contagem.resolvido).toBeGreaterThanOrEqual(rodadas * 0.9);
    expect(contagem.feita).toBeGreaterThanOrEqual(rodadas * 0.9);
    expect(contagem.fechada).toBeGreaterThanOrEqual(rodadas * 0.5);
  }, 600_000);
});

describe("CX11. falha passageira da renovação", () => {
  it("tenta de novo em cinco minutos", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const { conexaoId } = await mp.ligar(empresa, conta, credencialDeTeste());
    await chaveVenceEm(a, empresa, conexaoId, 1);
    const reserva = await mp.reservarRenovacao(empresa, conexaoId, null);
    expect(reserva.tipo).toBe("reservada");
    if (reserva.tipo !== "reservada") {
      return;
    }

    expect(
      await mp.falhaRenovacao(
        empresa,
        conexaoId,
        { versao: reserva.versao, reserva: reserva.reserva },
        "passageira",
      ),
    ).toBe(true);
    const { rows } = await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
      c.query<{ minutos: number }>(
        `SELECT extract(epoch FROM (renovando_ate - clock_timestamp())) / 60 AS minutos
           FROM public.mp_chaves WHERE empresa_id = $1 AND conexao_id = $2`,
        [empresa, conexaoId],
      ),
    );
    expect(Number(rows[0]?.minutos)).toBeGreaterThan(4.99);
    expect(Number(rows[0]?.minutos)).toBeLessThan(5.01);
  });
});

/** Segundos que faltam para `renovando_ate` (arredondados), ou `null` se a coluna está vazia. */
async function esperaDaChave(empresa: EmpresaId, conexaoId: string): Promise<number | null> {
  const { rows } = await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query<{ espera: number | null }>(
      `SELECT round(extract(epoch FROM (renovando_ate - clock_timestamp())))::int AS espera
         FROM public.mp_chaves WHERE empresa_id = $1 AND conexao_id = $2`,
      [empresa, conexaoId],
    ),
  );
  return rows[0]?.espera ?? null;
}

async function estadoDaConexao(
  empresa: EmpresaId,
  conexaoId: string,
): Promise<{ estado: string; problema: string | null }> {
  const { rows } = await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query<{ estado: string; problema: string | null }>(
      "SELECT estado, problema FROM public.mp_conexoes WHERE empresa_id = $1 AND id = $2",
      [empresa, conexaoId],
    ),
  );
  const linha = rows[0];
  if (linha === undefined) {
    throw new Error("sem conexão");
  }
  return linha;
}

describe("C3. chave de validade curta não faz o laço girar", () => {
  // Metade da validade (para baixo, no mínimo 60 s) até 60 dias; acima disso, nenhuma espera.
  it.each([
    [21_600, 10_800],
    [100, 60],
    [2_592_000, 1_296_000],
    [2_592_001, 1_296_000],
    [5_184_000, 2_592_000],
    [5_184_001, null],
    [15_552_000, null],
  ])("ligar com expires_in %i s: espera de %s s", async (validade, esperada) => {
    const empresa = await semearEmpresa(a);
    const { conexaoId } = await mp.ligar(
      empresa,
      await novaConta(a),
      credencialDeTeste({ expiraEmSegundos: validade }),
    );
    expect(await esperaDaChave(empresa, conexaoId)).toBe(esperada);
  });

  it("gravar a renovação com validade de 6 h: a espera nova é a metade, não a validade inteira", async () => {
    const empresa = await semearEmpresa(a);
    const { conexaoId } = await mp.ligar(empresa, await novaConta(a), credencialDeTeste());
    await chaveVenceEm(a, empresa, conexaoId, 1);
    const reserva = await mp.reservarRenovacao(empresa, conexaoId, null);
    if (reserva.tipo !== "reservada") {
      throw new Error(reserva.tipo);
    }
    const gravou = await mp.gravarRenovacao(
      empresa,
      conexaoId,
      { versao: reserva.versao, reserva: reserva.reserva },
      credencialDeTeste({ expiraEmSegundos: 21_600 }),
    );
    expect(gravou).toBe(true);
    expect(await esperaDaChave(empresa, conexaoId)).toBe(10_800);
  });
});

describe("B1. o 401 (versão atual) só toma a reserva por ocupada quando a espera é curta", () => {
  it("reserva de outro processo em curso (60 s): ocupada", async () => {
    const empresa = await semearEmpresa(a);
    const { conexaoId } = await mp.ligar(empresa, await novaConta(a), credencialDeTeste());
    await chaveVenceEm(a, empresa, conexaoId, 1);
    expect((await mp.reservarRenovacao(empresa, conexaoId, null)).tipo).toBe("reservada");

    expect((await mp.reservarRenovacao(empresa, conexaoId, 1)).tipo).toBe("ocupada");
  });

  it("falha passageira recente (5 min): ocupada", async () => {
    const empresa = await semearEmpresa(a);
    const { conexaoId } = await mp.ligar(empresa, await novaConta(a), credencialDeTeste());
    await chaveVenceEm(a, empresa, conexaoId, 1);
    const reserva = await mp.reservarRenovacao(empresa, conexaoId, null);
    if (reserva.tipo !== "reservada") {
      throw new Error(reserva.tipo);
    }
    await mp.falhaRenovacao(
      empresa,
      conexaoId,
      { versao: reserva.versao, reserva: reserva.reserva },
      "passageira",
    );

    expect((await mp.reservarRenovacao(empresa, conexaoId, 1)).tipo).toBe("ocupada");
  });

  it("espera acima da passageira (5 min 30 s): não é ocupada", async () => {
    const empresa = await semearEmpresa(a);
    const { conexaoId } = await mp.ligar(empresa, await novaConta(a), credencialDeTeste());
    await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
      c.query(
        "UPDATE public.mp_chaves SET renovando_ate = clock_timestamp() + interval '330 seconds' WHERE empresa_id = $1 AND conexao_id = $2",
        [empresa, conexaoId],
      ),
    );

    expect((await mp.reservarRenovacao(empresa, conexaoId, 1)).tipo).toBe("reservada");
  });

  it.each([
    ["6 h", 21_600],
    ["30 dias", 2_592_000],
  ])(
    "chave de %s (espera da fila de metade da validade): não segura o 401",
    async (_, validade) => {
      const empresa = await semearEmpresa(a);
      const { conexaoId } = await mp.ligar(
        empresa,
        await novaConta(a),
        credencialDeTeste({ expiraEmSegundos: validade }),
      );

      expect((await mp.reservarRenovacao(empresa, conexaoId, 1)).tipo).toBe("reservada");
    },
  );
});

describe("C4. chave nova válida tira a conta de sem acesso", () => {
  /**
   * Conta com chave e uma cobrança (criada enquanto a conta está ligada, como o trigger exige), a
   * renovação reservada (a tarefa do laço) e, depois, a conta marcada sem acesso.
   */
  async function contaReservadaEmSemAcesso(
    estado: "ligada" | "encerrando",
    m: Mundo,
    telefone: string,
  ) {
    const conta = await novaConta(a);
    const { conexaoId } = await mp.ligar(m.empresa, conta, credencialDeTeste());
    const cobranca = await semearReserva(a, comConexao(m, conexaoId), {
      inicio: sp(diaDeHoje(3), "10:00"),
      telefone,
      checkout: true,
    });
    // A conferência fica agendada para daqui a duas horas: a conta parada a segura até ser religada.
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query(
          "UPDATE public.cobrancas SET conferir_em = clock_timestamp() + interval '2 hours' WHERE id = $1",
          [cobranca.cobrancaId],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    await chaveVenceEm(a, m.empresa, conexaoId, 1);
    const reserva = await mp.reservarRenovacao(m.empresa, conexaoId, null);
    if (reserva.tipo !== "reservada") {
      throw new Error(reserva.tipo);
    }
    if (estado === "encerrando") {
      await mp.ligar(m.empresa, await novaConta(a), credencialDeTeste({ mpUsuario: "2222222" }));
    }
    const chave = await mp.chave(m.empresa, conexaoId);
    if (chave === null) {
      throw new Error("sem chave");
    }
    expect(await mp.marcarSemAcesso(m.empresa, conexaoId, chave.versao)).toBe(true);
    return {
      conexaoId,
      cobrancaId: cobranca.cobrancaId,
      reserva: { versao: reserva.versao, reserva: reserva.reserva },
    };
  }

  /** Uma devolução que o laço ainda vai tentar (pendente) e outra já falha, da mesma cobrança. */
  async function devolucoesDaCobranca(empresa: EmpresaId, cobrancaId: string) {
    const pendente = await semearDevolucao(a, empresa, cobrancaId, 8000);
    await a.comEmpresa(
      empresa,
      (tx) =>
        tx.query(
          "UPDATE public.devolucoes SET proxima_em = clock_timestamp() + interval '2 hours' WHERE id = $1",
          [pendente.devolucaoId],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    const falha = await semearDevolucao(a, empresa, cobrancaId, 8000);
    await a.comEmpresa(
      empresa,
      (tx) =>
        tx.query(
          "UPDATE public.devolucoes SET estado = 'falhou', proxima_em = clock_timestamp() + interval '1 hour' WHERE id = $1",
          [falha.devolucaoId],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    return { pendente: pendente.devolucaoId, falha: falha.devolucaoId };
  }

  it("sem acesso + renovação gravada: volta a ligada, sem problema, e acorda as conferências e as devoluções pendentes", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { conexaoId, cobrancaId, reserva } = await contaReservadaEmSemAcesso(
      "ligada",
      m,
      fone(10),
    );
    const devolucoes = await devolucoesDaCobranca(m.empresa, cobrancaId);

    expect(await mp.gravarRenovacao(m.empresa, conexaoId, reserva, credencialDeTeste())).toBe(true);

    expect(await estadoDaConexao(m.empresa, conexaoId)).toEqual({
      estado: "ligada",
      problema: null,
    });
    const conferencia = await donoQuery<{ acordada: boolean }>(
      a,
      "SELECT conferir_em <= clock_timestamp() AS acordada FROM public.cobrancas WHERE id = $1",
      [cobrancaId],
      m.empresa,
    );
    expect(conferencia[0]?.acordada).toBe(true);
    const lidas = await donoQuery<{ id: string; estado: string; acordada: boolean }>(
      a,
      "SELECT id, estado, proxima_em <= clock_timestamp() AS acordada FROM public.devolucoes",
      [],
      m.empresa,
    );
    expect(lidas.find((d) => d.id === devolucoes.pendente)).toMatchObject({
      estado: "pendente",
      acordada: true,
    });
    // A falha não muda: quem a reabre é o religar, não a renovação.
    expect(lidas.find((d) => d.id === devolucoes.falha)).toMatchObject({ estado: "falhou" });
  });

  it("encerrando com problema 'sem acesso': continua encerrando, sem problema, e acorda a conferência", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { conexaoId, cobrancaId, reserva } = await contaReservadaEmSemAcesso(
      "encerrando",
      m,
      fone(11),
    );
    expect(await estadoDaConexao(m.empresa, conexaoId)).toEqual({
      estado: "encerrando",
      problema: "sem_acesso",
    });

    expect(await mp.gravarRenovacao(m.empresa, conexaoId, reserva, credencialDeTeste())).toBe(true);

    expect(await estadoDaConexao(m.empresa, conexaoId)).toEqual({
      estado: "encerrando",
      problema: null,
    });
    const conferencia = await donoQuery<{ acordada: boolean }>(
      a,
      "SELECT conferir_em <= clock_timestamp() AS acordada FROM public.cobrancas WHERE id = $1",
      [cobrancaId],
      m.empresa,
    );
    expect(conferencia[0]?.acordada).toBe(true);
  });

  it("sem acesso, mas já há outra conta ligada: a chave nova é gravada (true), e a conta fica sem acesso", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { conexaoId, reserva } = await contaReservadaEmSemAcesso("ligada", m, fone(15));
    // Outra conta ligada na mesma empresa, por SQL (o índice único deixa: a de cima é sem acesso).
    await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query(
        `INSERT INTO public.mp_conexoes (empresa_id, mp_usuario, ambiente, estado, ligada_por)
         VALUES ($1, '3333333', 'producao', 'ligada', $2)`,
        [m.empresa, a.ator],
      ),
    );

    expect(await mp.gravarRenovacao(m.empresa, conexaoId, reserva, credencialDeTeste())).toBe(true);

    expect(await estadoDaConexao(m.empresa, conexaoId)).toEqual({
      estado: "sem_acesso",
      problema: "sem_acesso",
    });
  });
});

describe("C5. aviso que chega com a conta desligada não se perde", () => {
  it("religar a mesma conta acorda as cobranças dela com aviso ainda não consultado, e só essas", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const empresa = m.empresa;
    const conta = await novaConta(a);
    const { conexaoId } = await mp.ligar(empresa, conta, credencialDeTeste());
    const comAviso = await semearReserva(a, comConexao(m, conexaoId), {
      inicio: sp(diaDeHoje(3), "10:00"),
      telefone: fone(12),
      checkout: true,
    });
    const semAviso = await semearReserva(a, comConexao(m, conexaoId), {
      inicio: sp(diaDeHoje(3), "11:00"),
      telefone: fone(13),
      checkout: true,
    });
    const conferencias = criarConferencias({ comEmpresa: a.comEmpresa });
    await conferencias.receberAviso(empresa, comAviso.cobrancaId, "5550001");
    await a.comEmpresa(
      empresa,
      (tx) =>
        tx.query(
          "UPDATE public.cobrancas SET conferir_em = NULL WHERE empresa_id = $1 AND id = ANY($2::uuid[])",
          [empresa, [comAviso.cobrancaId, semAviso.cobrancaId]],
        ),
      { atorId: ATOR_PAGAMENTO },
    );

    await mp.desligar(empresa, conta);
    await mp.ligar(empresa, conta, credencialDeTeste());

    const { rows } = await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
      c.query<{ id: string; acordada: boolean }>(
        "SELECT id, conferir_em IS NOT NULL AS acordada FROM public.cobrancas WHERE empresa_id = $1",
        [empresa],
      ),
    );
    const por = new Map(rows.map((r) => [r.id, r.acordada]));
    expect(por.get(comAviso.cobrancaId)).toBe(true);
    expect(por.get(semAviso.cobrancaId)).toBe(false);
  });
});

describe("S-3. gravar a renovação e acordar só o que é desta conexão", () => {
  /** `conferir_em` da cobrança, como texto (sem conversão de fuso); `null` se vazio. */
  async function conferirEmDa(empresa: EmpresaId, cobrancaId: string): Promise<string | null> {
    const linha = await sqlDono<{ t: string | null }>(
      empresa,
      "SELECT conferir_em::text AS t FROM public.cobrancas WHERE id = $1",
      [cobrancaId],
    );
    return linha?.t ?? null;
  }

  /** `proxima_em` da devolução, como texto. */
  async function proximaEmDa(empresa: EmpresaId, devolucaoId: string): Promise<string | null> {
    const linha = await sqlDono<{ t: string | null }>(
      empresa,
      "SELECT proxima_em::text AS t FROM public.devolucoes WHERE id = $1",
      [devolucaoId],
    );
    return linha?.t ?? null;
  }

  it("N6: gravar a renovação de chave de 180 dias zera a reserva (não fica a de 60 s)", async () => {
    const empresa = await semearEmpresa(a);
    const { conexaoId } = await mp.ligar(empresa, await novaConta(a), credencialDeTeste());
    await chaveVenceEm(a, empresa, conexaoId, 1);
    const reserva = await mp.reservarRenovacao(empresa, conexaoId, null);
    if (reserva.tipo !== "reservada") {
      throw new Error(reserva.tipo);
    }

    expect(
      await mp.gravarRenovacao(
        empresa,
        conexaoId,
        { versao: reserva.versao, reserva: reserva.reserva },
        credencialDeTeste(),
      ),
    ).toBe(true);
    expect(await esperaDaChave(empresa, conexaoId)).toBeNull();
  });

  it("M15b: renovação de OUTRO ambiente da mesma conta (teste, com conta de produção) não é gravada", async () => {
    const empresa = await semearEmpresa(a);
    const { conexaoId } = await mp.ligar(
      empresa,
      await novaConta(a),
      credencialDeTeste({ ambiente: "producao" }),
    );
    await chaveVenceEm(a, empresa, conexaoId, 1);
    const reserva = await mp.reservarRenovacao(empresa, conexaoId, null);
    if (reserva.tipo !== "reservada") {
      throw new Error(reserva.tipo);
    }
    const antes = await mp.chave(empresa, conexaoId);

    expect(
      await mp.gravarRenovacao(
        empresa,
        conexaoId,
        { versao: reserva.versao, reserva: reserva.reserva },
        credencialDeTeste({ ambiente: "teste" }),
      ),
    ).toBe(false);
    expect((await mp.chave(empresa, conexaoId))?.versao).toBe(antes?.versao);
  });

  it("N9: aviso já consultado não acorda a conferência (só o que ainda não foi consultado)", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const empresa = m.empresa;
    const conta = await novaConta(a);
    const { conexaoId } = await mp.ligar(empresa, conta, credencialDeTeste());
    const reserva = await semearReserva(a, comConexao(m, conexaoId), {
      inicio: sp(diaDeHoje(3), "10:00"),
      telefone: fone(18),
      checkout: true,
    });
    const conferencias = criarConferencias({ comEmpresa: a.comEmpresa });
    await conferencias.receberAviso(empresa, reserva.cobrancaId, "5550003");
    await a.comEmpresa(
      empresa,
      (tx) =>
        tx.query(
          "UPDATE public.cobrancas_avisos SET consultado_em = clock_timestamp() WHERE empresa_id = $1 AND cobranca_id = $2",
          [empresa, reserva.cobrancaId],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    await a.comEmpresa(
      empresa,
      (tx) =>
        tx.query(
          "UPDATE public.cobrancas SET conferir_em = NULL WHERE empresa_id = $1 AND id = $2",
          [empresa, reserva.cobrancaId],
        ),
      { atorId: ATOR_PAGAMENTO },
    );

    await mp.desligar(empresa, conta);
    await mp.ligar(empresa, conta, credencialDeTeste());

    expect(await conferirEmDa(empresa, reserva.cobrancaId)).toBeNull();
  });

  it("N10: ligar outra conta não mexe na conferência da conta que saiu", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const empresa = m.empresa;
    const { conexaoId: contaA } = await mp.ligar(empresa, await novaConta(a), credencialDeTeste());
    const reserva = await semearReserva(a, comConexao(m, contaA), {
      inicio: sp(diaDeHoje(3), "10:00"),
      telefone: fone(19),
      checkout: true,
    });
    await a.comEmpresa(
      empresa,
      (tx) =>
        tx.query(
          "UPDATE public.cobrancas SET conferir_em = clock_timestamp() + interval '2 hours' WHERE id = $1",
          [reserva.cobrancaId],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    const antes = await conferirEmDa(empresa, reserva.cobrancaId);

    await mp.ligar(empresa, await novaConta(a), credencialDeTeste({ mpUsuario: "2222222" }));

    expect(antes).not.toBeNull();
    expect(await conferirEmDa(empresa, reserva.cobrancaId)).toBe(antes);
  });

  it("N11: ligar outra conta não mexe na devolução pendente da conta que saiu", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const empresa = m.empresa;
    const { conexaoId: contaA } = await mp.ligar(empresa, await novaConta(a), credencialDeTeste());
    const reserva = await semearReserva(a, comConexao(m, contaA), {
      inicio: sp(diaDeHoje(3), "10:00"),
      telefone: fone(20),
    });
    const devolucao = await semearDevolucao(a, empresa, reserva.cobrancaId, 8000);
    await a.comEmpresa(
      empresa,
      (tx) =>
        tx.query(
          "UPDATE public.devolucoes SET proxima_em = clock_timestamp() + interval '1 hour' WHERE id = $1",
          [devolucao.devolucaoId],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    const antes = await proximaEmDa(empresa, devolucao.devolucaoId);

    await mp.ligar(empresa, await novaConta(a), credencialDeTeste({ mpUsuario: "2222222" }));

    expect(antes).not.toBeNull();
    expect(await proximaEmDa(empresa, devolucao.devolucaoId)).toBe(antes);
  });
});

describe("M14, M15, M16, M36, M37, M39. os mutantes da revisão 1 em conexões", () => {
  it("M14: religar a conta não reabre a devolução falha de OUTRA conta da empresa", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const empresa = m.empresa;
    const contaB = await novaConta(a);
    const { conexaoId: b } = await mp.ligar(
      empresa,
      contaB,
      credencialDeTeste({ mpUsuario: "2222222" }),
    );
    const reservaB = await semearReserva(a, comConexao(m, b), {
      inicio: sp(diaDeHoje(3), "10:00"),
      telefone: fone(14),
    });
    const devolucaoB = await semearDevolucao(a, empresa, reservaB.cobrancaId, 8000);
    await a.comEmpresa(
      empresa,
      (tx) =>
        tx.query(
          "UPDATE public.devolucoes SET estado = 'falhou', proxima_em = clock_timestamp() + interval '1 hour' WHERE id = $1",
          [devolucaoB.devolucaoId],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    // A conta A entra (B vira encerrando) e volta depois a ser ligada: só as falhas de A reabrem.
    const contaA = await novaConta(a);
    await mp.ligar(empresa, contaA, credencialDeTeste({ mpUsuario: "1111111" }));
    await mp.ligar(empresa, contaA, credencialDeTeste({ mpUsuario: "1111111" }));

    const { rows } = await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
      c.query<{ estado: string }>("SELECT estado FROM public.devolucoes WHERE id = $1", [
        devolucaoB.devolucaoId,
      ]),
    );
    expect(rows[0]?.estado).toBe("falhou");
  });

  it("M15: renovação de OUTRA conta do MP não é gravada na conta ligada", async () => {
    const empresa = await semearEmpresa(a);
    const { conexaoId } = await mp.ligar(empresa, await novaConta(a), credencialDeTeste());
    await chaveVenceEm(a, empresa, conexaoId, 1);
    const reserva = await mp.reservarRenovacao(empresa, conexaoId, null);
    if (reserva.tipo !== "reservada") {
      throw new Error(reserva.tipo);
    }
    const antes = await mp.chave(empresa, conexaoId);

    const gravou = await mp.gravarRenovacao(
      empresa,
      conexaoId,
      { versao: reserva.versao, reserva: reserva.reserva },
      credencialDeTeste({ mpUsuario: "7777777", acesso: "APP_USR-de-outra-conta" }),
    );

    expect(gravou).toBe(false);
    expect((await mp.chave(empresa, conexaoId))?.versao).toBe(antes?.versao);
    expect((await mp.situacao(empresa))?.mpUsuario).toBe("1234567890");
  });

  it("M16: renovação com a reserva de OUTRA tentativa não é gravada (chave velha por cima da nova)", async () => {
    const empresa = await semearEmpresa(a);
    const { conexaoId } = await mp.ligar(empresa, await novaConta(a), credencialDeTeste());
    await chaveVenceEm(a, empresa, conexaoId, 1);
    const reserva = await mp.reservarRenovacao(empresa, conexaoId, null);
    if (reserva.tipo !== "reservada") {
      throw new Error(reserva.tipo);
    }
    const antes = await mp.chave(empresa, conexaoId);

    const gravou = await mp.gravarRenovacao(
      empresa,
      conexaoId,
      { versao: reserva.versao, reserva: "2000-01-01 00:00:00.000000+00" },
      credencialDeTeste(),
    );

    expect(gravou).toBe(false);
    expect((await mp.chave(empresa, conexaoId))?.versao).toBe(antes?.versao);
  });

  it("M36: desligar alcança a conta sem acesso (vira encerrando)", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const { conexaoId } = await mp.ligar(empresa, conta, credencialDeTeste());
    const chave = await mp.chave(empresa, conexaoId);
    expect(await mp.marcarSemAcesso(empresa, conexaoId, chave?.versao ?? -1)).toBe(true);

    expect(await mp.desligar(empresa, conta)).toBe(true);
    expect(await estadoDaConexao(empresa, conexaoId)).toEqual({
      estado: "encerrando",
      problema: "sem_acesso",
    });
  });

  it("M37: trocar de conta também encerra a conta que estava sem acesso", async () => {
    const empresa = await semearEmpresa(a);
    const { conexaoId: velha } = await mp.ligar(empresa, await novaConta(a), credencialDeTeste());
    const chave = await mp.chave(empresa, velha);
    expect(await mp.marcarSemAcesso(empresa, velha, chave?.versao ?? -1)).toBe(true);

    await mp.ligar(empresa, await novaConta(a), credencialDeTeste({ mpUsuario: "5555555" }));

    expect((await estadoDaConexao(empresa, velha)).estado).toBe("encerrando");
  });

  it("M39: religar com chave de 180 dias zera a reserva da renovação antiga (sem esperar 24 h)", async () => {
    const empresa = await semearEmpresa(a);
    const conta = await novaConta(a);
    const { conexaoId } = await mp.ligar(empresa, conta, credencialDeTeste());
    await chaveVenceEm(a, empresa, conexaoId, 1);
    expect((await mp.reservarRenovacao(empresa, conexaoId, null)).tipo).toBe("reservada");
    expect(await esperaDaChave(empresa, conexaoId)).not.toBeNull();

    await mp.ligar(empresa, conta, credencialDeTeste({ expiraEmSegundos: 15_552_000 }));

    expect(await esperaDaChave(empresa, conexaoId)).toBeNull();
  });
});
