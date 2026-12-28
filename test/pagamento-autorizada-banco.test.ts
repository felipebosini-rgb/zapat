import { readFileSync } from "node:fs";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Transacao } from "../src/db/com-empresa.ts";
import { criarFilaPagamentos } from "../src/db/fila-pagamentos.ts";
import { criarPlataforma, type Plataforma } from "../src/db/plataforma.ts";
import { ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { sha256 } from "../src/seguranca/token.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  erroDe,
  fecharAmbiente,
  limparTudo,
  semearEmpresa,
} from "./ajudantes/agenda.ts";
import { criarConta } from "./ajudantes/banco.ts";
import {
  autorizacaoNoPasso,
  novaConta,
  recuarEspera,
  sessaoDeTeste,
} from "./ajudantes/mercado-pago-banco.ts";
import { cifradoFalso, donoQuery } from "./ajudantes/pagamento.ts";
import { abrirSessaoDe, novoToken } from "./ajudantes/plataforma.ts";

/**
 * Conta a confirmar (B2a, PR A, etapa 1): a autorização com a conta à espera, o gatilho e os CHECKs
 * de `mp_autorizacoes`, a tarefa que vence a espera, o rótulo cifrado e o evento da senha pedida de
 * novo. Banco de verdade (SQL como zapat_app, salvo onde o teste diz dono). O MP não é chamado.
 */

let a: Ambiente;
beforeAll(async () => {
  a = await abrirAmbiente();
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

/** A conta da ação é a `ator`; o SQL é fixo no teste e os parâmetros vão à parte. */
function comoApp(
  empresa: EmpresaId,
  ator: ContaId,
  sql: string,
  params: unknown[] = [],
): Promise<pg.QueryResultRow[]> {
  return a.comEmpresa(empresa, async (tx) => (await tx.query(sql, params)).rows, {
    atorId: ator,
  });
}

/** O gatilho recusa com 23514 e a mensagem dele, sem constraint (o CHECK daria o nome). */
function esperaGatilho(erro: { code?: string; message: string; constraint?: string }): void {
  expect(erro.code).toBe("23514");
  expect(erro.message).toBe("autorizacao_invalida");
  expect(erro.constraint).toBeUndefined();
}

/**
 * Um INSERT do app em `mp_autorizacoes` com a própria conta. `extras` são pares coluna e expressão
 * SQL fixa; a expressão pode usar `$6` em diante, com `params` nessa ordem.
 */
function inserir(
  empresa: EmpresaId,
  ator: ContaId,
  extras: ReadonlyArray<readonly [string, string]> = [],
  params: unknown[] = [],
): Promise<void> {
  const colunas = [
    "empresa_id",
    "conta_id",
    "estado_hash",
    "sessao_hash",
    "verificador",
    "expira_em",
    ...extras.map(([coluna]) => coluna),
  ];
  const valores = [
    "$1",
    "$2",
    "$3",
    "$4",
    "$5",
    "now() + interval '5 minutes'",
    ...extras.map(([, valor]) => valor),
  ];
  return a.comEmpresa(
    empresa,
    async (tx) => {
      await tx.query(
        `INSERT INTO public.mp_autorizacoes (${colunas.join(", ")})
         VALUES (${valores.join(", ")})`,
        [empresa, ator, sessaoDeTeste(), sessaoDeTeste(), cifradoFalso(), ...params],
      );
    },
    { atorId: ator },
  );
}

/** Troca a autorização por chaves novas (o que a volta do MP faz). */
const SQL_CHAVES = `UPDATE public.mp_autorizacoes
   SET mp_usuario = '222', ambiente = 'producao', acesso = $3, renovacao = $4, conta_rotulo = $5,
       chave_expira_em = clock_timestamp() + interval '180 days',
       autorizada_em = clock_timestamp(), confirmar_ate = clock_timestamp() + interval '15 minutes'
 WHERE empresa_id = $1 AND id = $2`;

function chaves(empresa: EmpresaId, id: string): unknown[] {
  return [empresa, id, cifradoFalso(), cifradoFalso(), cifradoFalso()];
}

/** Resolve a autorização (as chaves e o nome saem na mesma gravação). */
const SQL_RESOLVER = `UPDATE public.mp_autorizacoes
   SET acesso = NULL, renovacao = NULL, conta_rotulo = NULL, resolvida_em = clock_timestamp(),
       desfecho = $3
 WHERE empresa_id = $1 AND id = $2`;

/** Uma conexão `ligada` (ou `encerrando`), gravada na transação dada. Devolve o id. */
interface ConexaoTeste {
  readonly mpUsuario?: string;
  readonly ambiente?: "teste" | "producao";
  readonly estado?: "ligada" | "encerrando";
  readonly ligadaPor: ContaId;
}

async function inserirConexao(tx: Transacao, empresa: EmpresaId, o: ConexaoTeste): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO public.mp_conexoes (empresa_id, mp_usuario, ambiente, estado, ligada_por, apagar_chave_em)
     VALUES ($1, $2, $3, $4, $5,
             CASE WHEN $4 = 'encerrando' THEN clock_timestamp() + interval '1 hour' END)
     RETURNING id`,
    [empresa, o.mpUsuario ?? "222", o.ambiente ?? "producao", o.estado ?? "ligada", o.ligadaPor],
  );
  return rows[0]?.id ?? "";
}

/** A pessoa confirma numa só transação: a conexão (se houver) e depois a confirmação. */
function confirmarComConexao(
  empresa: EmpresaId,
  ator: ContaId,
  id: string,
  conexao?: ConexaoTeste,
): Promise<void> {
  return a.comEmpresa(
    empresa,
    async (tx) => {
      if (conexao !== undefined) {
        await inserirConexao(tx, empresa, conexao);
      }
      await tx.query(SQL_RESOLVER, [empresa, id, "confirmada"]);
    },
    { atorId: ator },
  );
}

async function linhaDaAutorizacao(
  empresa: EmpresaId,
  id: string,
): Promise<Record<string, unknown> | undefined> {
  const rows = await donoQuery<Record<string, unknown>>(
    a,
    `SELECT desfecho, resolvida_em IS NOT NULL AS resolvida, acesso IS NULL AS sem_acesso,
            renovacao IS NULL AS sem_renovacao, conta_rotulo IS NULL AS sem_rotulo,
            mp_usuario
       FROM public.mp_autorizacoes WHERE id = $1`,
    [id],
    empresa,
  );
  return rows[0];
}

describe("A17. gatilho e CHECKs de mp_autorizacoes", () => {
  it("A17a. INSERT do app já com usada_em, chaves, nome, prazos ou desfecho: o gatilho recusa todos", async () => {
    const empresa = await semearEmpresa(a);
    const pessoa = await novaConta(a);
    // Tudo preenchido de uma vez: o gatilho é quem recusa (ele roda antes dos CHECKs).
    esperaGatilho(
      await erroDe(
        inserir(
          empresa,
          pessoa,
          [
            ["usada_em", "clock_timestamp()"],
            ["mp_usuario", "'222'"],
            ["ambiente", "'producao'"],
            ["acesso", "$6"],
            ["renovacao", "$7"],
            ["chave_expira_em", "clock_timestamp() + interval '180 days'"],
            ["conta_rotulo", "$8"],
            ["autorizada_em", "clock_timestamp()"],
            ["confirmar_ate", "clock_timestamp() + interval '15 minutes'"],
            ["resolvida_em", "clock_timestamp()"],
            ["desfecho", "'descartada'"],
          ],
          [cifradoFalso(), cifradoFalso(), cifradoFalso()],
        ),
      ),
    );
    // Cada coluna nova, sozinha: o gatilho é quem recusa (sem ele, o CHECK ou a linha passariam).
    const sozinhas: ReadonlyArray<readonly [string, string]> = [
      ["usada_em", "clock_timestamp()"],
      ["mp_usuario", "'222'"],
      ["ambiente", "'producao'"],
      ["chave_expira_em", "clock_timestamp() + interval '180 days'"],
      ["autorizada_em", "clock_timestamp()"],
      ["confirmar_ate", "clock_timestamp() + interval '15 minutes'"],
      ["resolvida_em", "clock_timestamp()"],
      ["desfecho", "'descartada'"],
    ];
    for (const coluna of sozinhas) {
      esperaGatilho(await erroDe(inserir(empresa, pessoa, [coluna])));
    }
    for (const coluna of ["acesso", "renovacao", "conta_rotulo"]) {
      esperaGatilho(await erroDe(inserir(empresa, pessoa, [[coluna, "$6"]], [cifradoFalso()])));
    }
  });

  it("A17o. INSERT com a conta de outra pessoa (a conta da linha não é a do ator): o gatilho recusa", async () => {
    const empresa = await semearEmpresa(a);
    const pessoaA = await novaConta(a);
    const pessoaB = await novaConta(a);
    esperaGatilho(
      await erroDe(
        a.comEmpresa(
          empresa,
          (tx) =>
            tx.query(
              `INSERT INTO public.mp_autorizacoes
                 (empresa_id, conta_id, estado_hash, sessao_hash, verificador, expira_em)
               VALUES ($1, $2, $3, $4, $5, now() + interval '5 minutes')`,
              [empresa, pessoaB, sessaoDeTeste(), sessaoDeTeste(), cifradoFalso()],
            ),
          { atorId: pessoaA },
        ),
      ),
    );
  });

  it("A17p. criada e já vencida: usar a linha recusa pelo gatilho (o prazo da tentativa acabou)", async () => {
    const empresa = await semearEmpresa(a);
    const pessoaA = await novaConta(a);
    const id = await autorizacaoNoPasso(a, empresa, pessoaA, "criada");
    // Como dono, sem o gatilho de transição: criada e expirada, com o CHECK de prazo respeitado.
    await comoDonoAtor(a.dono, empresa, pessoaA, async (c) => {
      await c.query(
        "ALTER TABLE public.mp_autorizacoes DISABLE TRIGGER mp_autorizacoes_2_transicao",
      );
      await c.query(
        `UPDATE public.mp_autorizacoes
            SET criado_em = now() - interval '20 minutes', expira_em = now() - interval '10 minutes'
          WHERE empresa_id = $1 AND id = $2`,
        [empresa, id],
      );
      await c.query(
        "ALTER TABLE public.mp_autorizacoes ENABLE TRIGGER mp_autorizacoes_2_transicao",
      );
    });
    esperaGatilho(
      await erroDe(
        comoApp(
          empresa,
          pessoaA,
          "UPDATE public.mp_autorizacoes SET usada_em = clock_timestamp() WHERE empresa_id = $1 AND id = $2",
          [empresa, id],
        ),
      ),
    );
  });

  it("A17b. INSERT com o ator de pagamento: 42501 ator_nao_permitido", async () => {
    const empresa = await semearEmpresa(a);
    expect(await erroDe(inserir(empresa, ATOR_PAGAMENTO))).toMatchObject({
      code: "42501",
      message: "ator_nao_permitido",
    });
  });

  it("A17c. linha usada: o pagamento grava chaves, B grava chaves, A troca só a conta, A troca a conta e o vencimento: o gatilho recusa os quatro", async () => {
    const empresa = await semearEmpresa(a);
    const pessoaA = await novaConta(a);
    const pessoaB = await novaConta(a);
    const id = await autorizacaoNoPasso(a, empresa, pessoaA, "usada");

    esperaGatilho(await erroDe(comoApp(empresa, ATOR_PAGAMENTO, SQL_CHAVES, chaves(empresa, id))));
    esperaGatilho(await erroDe(comoApp(empresa, pessoaB, SQL_CHAVES, chaves(empresa, id))));
    esperaGatilho(
      await erroDe(
        comoApp(
          empresa,
          pessoaA,
          "UPDATE public.mp_autorizacoes SET mp_usuario = '333' WHERE empresa_id = $1 AND id = $2",
          [empresa, id],
        ),
      ),
    );
    // Como dono, porque o app não tem UPDATE em expira_em.
    esperaGatilho(
      await erroDe(
        comoDonoAtor(a.dono, empresa, pessoaA, (c) =>
          c.query(
            `UPDATE public.mp_autorizacoes
                SET mp_usuario = '222', ambiente = 'producao', acesso = $3, renovacao = $4,
                    conta_rotulo = $5, chave_expira_em = clock_timestamp() + interval '180 days',
                    expira_em = clock_timestamp() + interval '1 hour'
              WHERE empresa_id = $1 AND id = $2`,
            chaves(empresa, id),
          ),
        ),
      ),
    );
  });

  it("A17d. linha criada: A grava chaves sem ter usado; B usa a linha: o gatilho recusa os dois", async () => {
    const empresa = await semearEmpresa(a);
    const pessoaA = await novaConta(a);
    const pessoaB = await novaConta(a);
    const id = await autorizacaoNoPasso(a, empresa, pessoaA, "criada");

    esperaGatilho(await erroDe(comoApp(empresa, pessoaA, SQL_CHAVES, chaves(empresa, id))));
    esperaGatilho(
      await erroDe(
        comoApp(
          empresa,
          pessoaB,
          "UPDATE public.mp_autorizacoes SET usada_em = clock_timestamp() WHERE empresa_id = $1 AND id = $2",
          [empresa, id],
        ),
      ),
    );
    // Sem usar, nem "usada_em nulo" (nada muda) passa; nem usar junto com outra coluna.
    esperaGatilho(
      await erroDe(
        comoApp(
          empresa,
          pessoaA,
          "UPDATE public.mp_autorizacoes SET usada_em = NULL WHERE empresa_id = $1 AND id = $2",
          [empresa, id],
        ),
      ),
    );
    esperaGatilho(
      await erroDe(
        comoApp(
          empresa,
          pessoaA,
          `UPDATE public.mp_autorizacoes SET usada_em = clock_timestamp(), mp_usuario = '333'
            WHERE empresa_id = $1 AND id = $2`,
          [empresa, id],
        ),
      ),
    );
  });

  it("A17e. linha autorizada: o pagamento confirma, descarta ou substitui; B descarta; B confirma com a conexão ligada na mesma transação: o gatilho recusa os cinco", async () => {
    const empresa = await semearEmpresa(a);
    const pessoaA = await novaConta(a);
    const pessoaB = await novaConta(a);
    const id = await autorizacaoNoPasso(a, empresa, pessoaA, "autorizada");

    for (const desfecho of ["confirmada", "descartada", "substituida"]) {
      esperaGatilho(
        await erroDe(comoApp(empresa, ATOR_PAGAMENTO, SQL_RESOLVER, [empresa, id, desfecho])),
      );
    }
    esperaGatilho(
      await erroDe(comoApp(empresa, pessoaB, SQL_RESOLVER, [empresa, id, "descartada"])),
    );
    // A conexão está na mesma transação: a recusa tem de ser a de dono, não a falta da conexão.
    esperaGatilho(
      await erroDe(
        confirmarComConexao(empresa, pessoaB, id, {
          mpUsuario: "222",
          ambiente: "producao",
          ligadaPor: pessoaB,
        }),
      ),
    );
  });

  it("A17f. linha autorizada: B substitui; A descarta antes do prazo; A descarta depois do prazo (960 s): aceitos, sem chaves nem nome, conta mantida", async () => {
    const pessoaA = await novaConta(a);
    const pessoaB = await novaConta(a);

    const empresaSub = await semearEmpresa(a);
    const substituida = await autorizacaoNoPasso(a, empresaSub, pessoaA, "autorizada");
    await comoApp(empresaSub, pessoaB, SQL_RESOLVER, [empresaSub, substituida, "substituida"]);
    expect(await linhaDaAutorizacao(empresaSub, substituida)).toEqual({
      desfecho: "substituida",
      resolvida: true,
      sem_acesso: true,
      sem_renovacao: true,
      sem_rotulo: true,
      mp_usuario: "222",
    });

    const empresaAntes = await semearEmpresa(a);
    const antes = await autorizacaoNoPasso(a, empresaAntes, pessoaA, "autorizada");
    await comoApp(empresaAntes, pessoaA, SQL_RESOLVER, [empresaAntes, antes, "descartada"]);
    expect(await linhaDaAutorizacao(empresaAntes, antes)).toEqual({
      desfecho: "descartada",
      resolvida: true,
      sem_acesso: true,
      sem_renovacao: true,
      sem_rotulo: true,
      mp_usuario: "222",
    });

    const empresaDepois = await semearEmpresa(a);
    const depois = await autorizacaoNoPasso(a, empresaDepois, pessoaA, "autorizada");
    await recuarEspera(a, empresaDepois, depois, 960);
    await comoApp(empresaDepois, pessoaA, SQL_RESOLVER, [empresaDepois, depois, "descartada"]);
    expect(await linhaDaAutorizacao(empresaDepois, depois)).toEqual({
      desfecho: "descartada",
      resolvida: true,
      sem_acesso: true,
      sem_renovacao: true,
      sem_rotulo: true,
      mp_usuario: "222",
    });
  });

  it("A17g. vencida faltando 60 s (840 s recuados): o pagamento e A recebem o gatilho; passados 60 s (960): aceitos", async () => {
    for (const quem of ["pagamento", "pessoa"] as const) {
      const empresa = await semearEmpresa(a);
      const pessoaA = await novaConta(a);
      const ator = quem === "pessoa" ? pessoaA : ATOR_PAGAMENTO;
      const id = await autorizacaoNoPasso(a, empresa, pessoaA, "autorizada");

      await recuarEspera(a, empresa, id, 840);
      esperaGatilho(await erroDe(comoApp(empresa, ator, SQL_RESOLVER, [empresa, id, "vencida"])));

      // Mais 120 s: 960 no total, 60 s depois do prazo.
      await recuarEspera(a, empresa, id, 120);
      await comoApp(empresa, ator, SQL_RESOLVER, [empresa, id, "vencida"]);
      expect(await linhaDaAutorizacao(empresa, id)).toMatchObject({ desfecho: "vencida" });
    }
  });

  it("A17h. confirmada pela pessoa A, dentro do prazo, sem conexão válida: o gatilho recusa, sem constraint, nos cinco casos", async () => {
    const pessoaA = await novaConta(a);
    const pessoaB = await novaConta(a);
    const casos: ReadonlyArray<readonly [string, ConexaoTeste | undefined]> = [
      ["sem conexão", undefined],
      ["conexão de outro número", { mpUsuario: "999", ligadaPor: pessoaA }],
      ["conexão de outro ambiente", { ambiente: "teste", ligadaPor: pessoaA }],
      ["mesma conta, ligada por B", { ligadaPor: pessoaB }],
      ["mesma conta, em encerrando", { estado: "encerrando", ligadaPor: pessoaA }],
    ];
    for (const [, conexao] of casos) {
      const empresa = await semearEmpresa(a);
      const id = await autorizacaoNoPasso(a, empresa, pessoaA, "autorizada");
      esperaGatilho(await erroDe(confirmarComConexao(empresa, pessoaA, id, conexao)));
      expect(await linhaDaAutorizacao(empresa, id)).toMatchObject({ desfecho: null });
    }
  });

  it("A17q. a mesma conta, ligada por ela ANTES da autorização: confirmar sem ligar de novo é recusado; ligando na mesma transação, aceito", async () => {
    const empresa = await semearEmpresa(a);
    const pessoaA = await novaConta(a);
    // A ligação fica entre o uso da tentativa e a autorização: só `autorizada_em` a separa.
    const id = await autorizacaoNoPasso(a, empresa, pessoaA, "usada");
    const conexao = await a.comEmpresa(
      empresa,
      (tx) => inserirConexao(tx, empresa, { ligadaPor: pessoaA }),
      { atorId: pessoaA },
    );
    await comoApp(empresa, pessoaA, SQL_CHAVES, chaves(empresa, id));

    esperaGatilho(
      await erroDe(comoApp(empresa, pessoaA, SQL_RESOLVER, [empresa, id, "confirmada"])),
    );
    expect(await linhaDaAutorizacao(empresa, id)).toMatchObject({
      desfecho: null,
      sem_acesso: false,
    });

    await a.comEmpresa(
      empresa,
      async (tx) => {
        await tx.query(
          `UPDATE public.mp_conexoes SET ligada_em = clock_timestamp()
            WHERE empresa_id = $1 AND id = $2`,
          [empresa, conexao],
        );
        await tx.query(SQL_RESOLVER, [empresa, id, "confirmada"]);
      },
      { atorId: pessoaA },
    );
    expect(await linhaDaAutorizacao(empresa, id)).toMatchObject({ desfecho: "confirmada" });
  });

  it("A17i. confirmada com a conexão ligada na mesma transação, dentro do prazo: aceito", async () => {
    const empresa = await semearEmpresa(a);
    const pessoaA = await novaConta(a);
    const id = await autorizacaoNoPasso(a, empresa, pessoaA, "autorizada");

    await confirmarComConexao(empresa, pessoaA, id, {
      mpUsuario: "222",
      ambiente: "producao",
      ligadaPor: pessoaA,
    });
    expect(await linhaDaAutorizacao(empresa, id)).toMatchObject({
      desfecho: "confirmada",
      resolvida: true,
      sem_acesso: true,
    });
    expect(
      await donoQuery<{ n: number }>(
        a,
        "SELECT count(*)::int AS n FROM public.mp_conexoes WHERE estado = 'ligada'",
        [],
        empresa,
      ),
    ).toEqual([{ n: 1 }]);
  });

  it("A17j. igual à A17i com o prazo passado (960 s): 23514 com o constraint de prazo; a conexão não fica gravada", async () => {
    const empresa = await semearEmpresa(a);
    const pessoaA = await novaConta(a);
    const id = await autorizacaoNoPasso(a, empresa, pessoaA, "autorizada");
    await recuarEspera(a, empresa, id, 960);

    expect(
      await erroDe(
        confirmarComConexao(empresa, pessoaA, id, {
          mpUsuario: "222",
          ambiente: "producao",
          ligadaPor: pessoaA,
        }),
      ),
    ).toMatchObject({
      code: "23514",
      message: "autorizacao_invalida",
      constraint: "mp_autorizacoes_confirmar_no_prazo",
    });
    expect(
      await donoQuery<{ n: number }>(
        a,
        "SELECT count(*)::int AS n FROM public.mp_conexoes",
        [],
        empresa,
      ),
    ).toEqual([{ n: 0 }]);
    expect(await linhaDaAutorizacao(empresa, id)).toMatchObject({ desfecho: null });
  });

  it("A17k. linha com desfecho (cada um dos quatro): mudar o desfecho e voltar a gravar chaves: o gatilho recusa", async () => {
    const pessoaA = await novaConta(a);
    const pessoaB = await novaConta(a);
    const desfechos = ["confirmada", "descartada", "substituida", "vencida"] as const;
    for (const desfecho of desfechos) {
      const empresa = await semearEmpresa(a);
      const id = await autorizacaoNoPasso(a, empresa, pessoaA, "autorizada");
      // Cada desfecho pela pessoa e pelo ator que o podem gravar.
      if (desfecho === "confirmada") {
        await confirmarComConexao(empresa, pessoaA, id, {
          mpUsuario: "222",
          ambiente: "producao",
          ligadaPor: pessoaA,
        });
      } else if (desfecho === "descartada") {
        await comoApp(empresa, pessoaA, SQL_RESOLVER, [empresa, id, desfecho]);
      } else if (desfecho === "substituida") {
        await comoApp(empresa, pessoaB, SQL_RESOLVER, [empresa, id, desfecho]);
      } else {
        await recuarEspera(a, empresa, id, 960);
        await comoApp(empresa, ATOR_PAGAMENTO, SQL_RESOLVER, [empresa, id, desfecho]);
      }
      const outro = desfecho === "vencida" ? "descartada" : "vencida";
      esperaGatilho(
        await erroDe(
          comoApp(
            empresa,
            pessoaA,
            "UPDATE public.mp_autorizacoes SET desfecho = $3 WHERE empresa_id = $1 AND id = $2",
            [empresa, id, outro],
          ),
        ),
      );
      esperaGatilho(
        await erroDe(
          comoApp(
            empresa,
            pessoaA,
            `UPDATE public.mp_autorizacoes SET acesso = $3, renovacao = $4, conta_rotulo = $5
              WHERE empresa_id = $1 AND id = $2`,
            chaves(empresa, id),
          ),
        ),
      );
    }
  });

  it("A17l. linha autorizada: trocar só mp_usuario; trocar só acesso; gravar descartada e trocar mp_usuario junto: o gatilho recusa os três", async () => {
    const empresa = await semearEmpresa(a);
    const pessoaA = await novaConta(a);
    const id = await autorizacaoNoPasso(a, empresa, pessoaA, "autorizada");

    esperaGatilho(
      await erroDe(
        comoApp(
          empresa,
          pessoaA,
          "UPDATE public.mp_autorizacoes SET mp_usuario = '333' WHERE empresa_id = $1 AND id = $2",
          [empresa, id],
        ),
      ),
    );
    esperaGatilho(
      await erroDe(
        comoApp(
          empresa,
          pessoaA,
          "UPDATE public.mp_autorizacoes SET acesso = $3 WHERE empresa_id = $1 AND id = $2",
          [empresa, id, cifradoFalso()],
        ),
      ),
    );
    esperaGatilho(
      await erroDe(
        comoApp(
          empresa,
          pessoaA,
          `UPDATE public.mp_autorizacoes
              SET desfecho = 'descartada', resolvida_em = clock_timestamp(),
                  acesso = NULL, renovacao = NULL, conta_rotulo = NULL, mp_usuario = '333'
            WHERE empresa_id = $1 AND id = $2`,
          [empresa, id],
        ),
      ),
    );
  });

  it("A17m. CHECKs como dono, com o gatilho desligado, numa transação que termina em ROLLBACK: cada quebra recebe o constraint citado", async () => {
    const empresa = await semearEmpresa(a);
    const pessoaA = await novaConta(a);
    const id = await autorizacaoNoPasso(a, empresa, pessoaA, "autorizada");
    const bytesComecando = (tamanho: number, primeiro: number): Buffer =>
      Buffer.concat([Buffer.from([primeiro]), Buffer.alloc(tamanho - 1)]);
    // [quebra, atribuições do UPDATE ($3 em diante são `extras`), extras, constraint]
    const quebras: ReadonlyArray<readonly [string, string, unknown[], string]> = [
      ["renovação nula", "renovacao = NULL", [], "mp_autorizacoes_chaves_juntas"],
      ["mp_usuario nulo", "mp_usuario = NULL", [], "mp_autorizacoes_chaves_completas"],
      ["ambiente nulo", "ambiente = NULL", [], "mp_autorizacoes_chaves_completas"],
      ["chave_expira_em nula", "chave_expira_em = NULL", [], "mp_autorizacoes_chaves_completas"],
      [
        "autorizada_em e confirmar_ate nulos",
        "autorizada_em = NULL, confirmar_ate = NULL",
        [],
        "mp_autorizacoes_chaves_completas",
      ],
      [
        "acesso e renovação nulos, rótulo mantido",
        "acesso = NULL, renovacao = NULL",
        [],
        "mp_autorizacoes_rotulo_com_chaves",
      ],
      [
        "confirmar_ate 16 minutos depois",
        "confirmar_ate = autorizada_em + interval '16 minutes'",
        [],
        "mp_autorizacoes_prazo_confirmar",
      ],
      [
        "descartada com hora e chaves mantidas",
        "desfecho = 'descartada', resolvida_em = clock_timestamp()",
        [],
        "mp_autorizacoes_desfecho_sem_chaves",
      ],
      [
        "descartada sem hora, chaves e rótulo nulos",
        "acesso = NULL, renovacao = NULL, conta_rotulo = NULL, desfecho = 'descartada'",
        [],
        "mp_autorizacoes_desfecho_com_hora",
      ],
      [
        "desfecho fora da lista, com hora, chaves e rótulo nulos",
        "acesso = NULL, renovacao = NULL, conta_rotulo = NULL, desfecho = 'outro', resolvida_em = clock_timestamp()",
        [],
        "mp_autorizacoes_desfecho_valido",
      ],
      ["mp_usuario com letras", "mp_usuario = '12a'", [], "mp_autorizacoes_usuario_valido"],
      ["ambiente desconhecido", "ambiente = 'dev'", [], "mp_autorizacoes_ambiente_valido"],
      [
        "acesso com 40 bytes e formato 0x02",
        "acesso = $3",
        [bytesComecando(40, 2)],
        "mp_autorizacoes_acesso_cifrado",
      ],
      [
        "acesso com 33 bytes e formato 0x01",
        "acesso = $3",
        [bytesComecando(33, 1)],
        "mp_autorizacoes_acesso_cifrado",
      ],
      [
        "renovação com 40 bytes e formato 0x02",
        "renovacao = $3",
        [bytesComecando(40, 2)],
        "mp_autorizacoes_renovacao_cifrada",
      ],
      [
        "renovação com 33 bytes e formato 0x01",
        "renovacao = $3",
        [bytesComecando(33, 1)],
        "mp_autorizacoes_renovacao_cifrada",
      ],
      [
        "rótulo com 40 bytes e formato 0x02",
        "conta_rotulo = $3",
        [bytesComecando(40, 2)],
        "mp_autorizacoes_rotulo_cifrado",
      ],
      [
        "rótulo com 33 bytes e formato 0x01",
        "conta_rotulo = $3",
        [bytesComecando(33, 1)],
        "mp_autorizacoes_rotulo_cifrado",
      ],
    ];

    await a.dono.query("BEGIN");
    try {
      await a.dono.query(
        "SELECT set_config('app.empresa_id', $1, true), set_config('app.ator_id', $2, true)",
        [empresa, pessoaA],
      );
      await a.dono.query(
        "ALTER TABLE public.mp_autorizacoes DISABLE TRIGGER mp_autorizacoes_2_transicao",
      );
      for (const [i, [quebra, atribuicao, extras, constraint]] of quebras.entries()) {
        await a.dono.query(`SAVEPOINT q${i}`);
        const erro = await erroDe(
          a.dono.query(
            `UPDATE public.mp_autorizacoes SET ${atribuicao} WHERE empresa_id = $1 AND id = $2`,
            [empresa, id, ...extras],
          ),
        );
        await a.dono.query(`ROLLBACK TO SAVEPOINT q${i}`);
        expect(erro, quebra).toMatchObject({ code: "23514", constraint });
      }
    } finally {
      await a.dono.query("ROLLBACK");
    }
  });

  it("A17n. duas autorizadas na mesma empresa: 23505 com uma_pendente; em duas empresas: aceito", async () => {
    const empresa = await semearEmpresa(a);
    await autorizacaoNoPasso(a, empresa, await novaConta(a), "autorizada");
    expect(
      await erroDe(autorizacaoNoPasso(a, empresa, await novaConta(a), "autorizada")),
    ).toMatchObject({ code: "23505", constraint: "mp_autorizacoes_uma_pendente" });

    const outra = await semearEmpresa(a);
    await expect(autorizacaoNoPasso(a, outra, await novaConta(a), "autorizada")).resolves.toEqual(
      expect.any(String),
    );
  });
});

describe("A18, A22 e E. autorização entre empresas, prazo e tarefas", () => {
  it("A18. outra empresa não lê nem atualiza a autorização pelo id; zapat_app sem SELECT em plataforma.tarefas_pagamento", async () => {
    const empresaA = await semearEmpresa(a);
    const empresaB = await semearEmpresa(a);
    const pessoaA = await novaConta(a);
    const pessoaB = await novaConta(a);
    const id = await autorizacaoNoPasso(a, empresaA, pessoaA, "autorizada");

    expect(
      await comoApp(empresaB, pessoaB, "SELECT id FROM public.mp_autorizacoes WHERE id = $1", [id]),
    ).toEqual([]);
    expect(
      await comoApp(
        empresaB,
        pessoaB,
        `UPDATE public.mp_autorizacoes
            SET desfecho = 'descartada', resolvida_em = clock_timestamp(),
                acesso = NULL, renovacao = NULL, conta_rotulo = NULL
          WHERE id = $1 RETURNING id`,
        [id],
      ),
    ).toEqual([]);
    expect(await linhaDaAutorizacao(empresaA, id)).toMatchObject({ desfecho: null });
    expect(
      await donoQuery<{ ok: boolean }>(
        a,
        "SELECT has_table_privilege('zapat_app', 'plataforma.tarefas_pagamento', 'SELECT') AS ok",
      ),
    ).toEqual([{ ok: false }]);
  });

  it("A22. usada → autorizada: o banco põe a hora de agora e o prazo de 15 minutos, ignorando o que veio", async () => {
    const empresa = await semearEmpresa(a);
    const pessoaA = await novaConta(a);
    const id = await autorizacaoNoPasso(a, empresa, pessoaA, "usada");

    await comoApp(
      empresa,
      pessoaA,
      `UPDATE public.mp_autorizacoes
          SET mp_usuario = '222', ambiente = 'producao', acesso = $3, renovacao = $4,
              conta_rotulo = $5, chave_expira_em = clock_timestamp() + interval '180 days',
              autorizada_em = now() - interval '1 hour', confirmar_ate = now() + interval '10 hours'
        WHERE empresa_id = $1 AND id = $2`,
      chaves(empresa, id),
    );
    expect(
      await donoQuery<{ agora: boolean; quinze: boolean }>(
        a,
        `SELECT clock_timestamp() - autorizada_em < interval '1 minute' AS agora,
                confirmar_ate - autorizada_em = interval '15 minutes' AS quinze
           FROM public.mp_autorizacoes WHERE id = $1`,
        [id],
        empresa,
      ),
    ).toEqual([{ agora: true, quinze: true }]);
  });

  it("E1. espelho: criada, usada, autorizada e resolvida dão 0, 0, 1 e 0 tarefas; a tarefa tem o prazo e a empresa certos", async () => {
    const empresa = await semearEmpresa(a);
    const pessoaA = await novaConta(a);
    const tarefasDe = async (id: string): Promise<number> =>
      (
        await donoQuery<{ n: number }>(
          a,
          "SELECT count(*)::int AS n FROM plataforma.tarefas_pagamento WHERE tarefa = 'descartar_autorizacao' AND id = $1",
          [id],
        )
      )[0]?.n ?? -1;

    const criada = await autorizacaoNoPasso(a, empresa, pessoaA, "criada");
    expect(await tarefasDe(criada)).toBe(0);
    const usada = await autorizacaoNoPasso(a, empresa, pessoaA, "usada");
    expect(await tarefasDe(usada)).toBe(0);

    const autorizada = await autorizacaoNoPasso(a, empresa, pessoaA, "autorizada");
    expect(await tarefasDe(autorizada)).toBe(1);
    expect(
      await donoQuery<{ empresa_id: string; igual: boolean }>(
        a,
        `SELECT t.empresa_id, t.vence_em = m.confirmar_ate AS igual
           FROM plataforma.tarefas_pagamento t
           JOIN public.mp_autorizacoes m ON m.id = t.id
          WHERE t.tarefa = 'descartar_autorizacao' AND t.id = $1`,
        [autorizada],
        empresa,
      ),
    ).toEqual([{ empresa_id: empresa, igual: true }]);

    await comoApp(empresa, pessoaA, SQL_RESOLVER, [empresa, autorizada, "descartada"]);
    expect(await tarefasDe(autorizada)).toBe(0);
  });

  it("E2. pagamentos_a_fazer pelo pool do app: nenhuma antes do prazo; a linha com o id depois de recuar 960 s", async () => {
    const empresa = await semearEmpresa(a);
    const pessoaA = await novaConta(a);
    const id = await autorizacaoNoPasso(a, empresa, pessoaA, "autorizada");
    const aFazer = async (): Promise<string[]> =>
      (
        await a.pool.query<{ id: string }>(
          "SELECT tarefa, id FROM plataforma.pagamentos_a_fazer($1::text[], $2::integer)",
          [["descartar_autorizacao"], 500],
        )
      ).rows.map((l) => l.id);

    expect(await aFazer()).toEqual([]);
    await recuarEspera(a, empresa, id, 960);
    expect(await aFazer()).toEqual([id]);
  });

  it("E2b. a fila TypeScript aceita a tarefa descartar_autorizacao: depois de recuar 960 s, devolve a tarefa com o id e a empresa", async () => {
    const empresa = await semearEmpresa(a);
    const pessoaA = await novaConta(a);
    const id = await autorizacaoNoPasso(a, empresa, pessoaA, "autorizada");
    await recuarEspera(a, empresa, id, 960);
    const fila = criarFilaPagamentos({ executor: a.pool });
    expect(await fila.aFazer(["descartar_autorizacao"], 10)).toEqual([
      { tarefa: "descartar_autorizacao", id, empresaId: empresa },
    ]);
  });

  it("E3. rótulo de mp_conexoes pelo app: bytes cifrados entram; texto sem o byte 0x01 é recusado pelo constraint do rótulo", async () => {
    const empresa = await semearEmpresa(a);
    const pessoaA = await novaConta(a);
    const conexao = await a.comEmpresa(
      empresa,
      (tx) => inserirConexao(tx, empresa, { ligadaPor: pessoaA }),
      { atorId: pessoaA },
    );

    expect(
      await comoApp(
        empresa,
        pessoaA,
        "UPDATE public.mp_conexoes SET rotulo = $3 WHERE empresa_id = $1 AND id = $2 RETURNING id",
        [empresa, conexao, cifradoFalso()],
      ),
    ).toHaveLength(1);
    expect(
      await erroDe(
        comoApp(
          empresa,
          pessoaA,
          "UPDATE public.mp_conexoes SET rotulo = $3 WHERE empresa_id = $1 AND id = $2",
          [empresa, conexao, Buffer.from("x".repeat(40))],
        ),
      ),
    ).toMatchObject({ code: "23514", constraint: "mp_conexoes_rotulo_cifrado" });
  });

  it("E5. a migração tranca mp_conexoes antes de tarefas_pagamento, como o programa (a ordem inversa dá 40P01)", () => {
    const sql = readFileSync(
      new URL("../db/migracoes/20270115000001_conta_a_confirmar.sql", import.meta.url),
      "utf8",
    );
    const trancadas = [...sql.matchAll(/^ALTER TABLE (\S+)/gm)].map((m) => m[1]);
    expect(trancadas).toEqual([
      "public.mp_autorizacoes",
      "public.mp_conexoes",
      "plataforma.tarefas_pagamento",
    ]);
  });

  it("E4. app.pagamento_espelho_autorizacao() é SECURITY DEFINER", async () => {
    expect(
      await donoQuery<{ definer: boolean }>(
        a,
        "SELECT prosecdef AS definer FROM pg_proc WHERE oid = 'app.pagamento_espelho_autorizacao()'::regprocedure",
      ),
    ).toEqual([{ definer: true }]);
  });
});

describe("A20. registrar_senha_de_novo", () => {
  /** Reserva a tentativa de login (o IP dela é o que o evento leva). Falha se vier bloqueada. */
  async function reservar(plat: Plataforma, chave: Buffer, ip: string): Promise<string> {
    const id = await plat.reservarTentativaLogin(chave, ip);
    if (id === null) {
      throw new Error("reservar: tentativa bloqueada no teste");
    }
    return id;
  }

  /** Eventos de senha pedida de novo, lidos como dono (a tabela de eventos não tem RLS). */
  function eventos() {
    return donoQuery<{
      tipo: string;
      conta_id: string | null;
      empresa_id: string | null;
      ip: string | null;
      detalhe: unknown;
    }>(
      a,
      `SELECT tipo, conta_id, empresa_id, host(ip) AS ip, detalhe
         FROM plataforma.eventos_acesso WHERE tipo LIKE 'senha_de_novo_%' ORDER BY tipo`,
    );
  }

  it("A20a. sessão aberta com IP 10.0.0.1, tentativa com IP 10.0.0.2: dois eventos, com a conta e a empresa da sessão e o IP da tentativa", async () => {
    const plat = criarPlataforma(a.pool);
    const empresa = await semearEmpresa(a);
    const conta = await criarConta(a.dono, { email: "dona@salao.test", empresaId: empresa });
    const sessao = await abrirSessaoDe(plat, conta, "10.0.0.1");
    const chave = sha256("dona@salao.test");

    await plat.registrarSenhaDeNovo(sessao.hash, await reservar(plat, chave, "10.0.0.2"), true);
    expect((await eventos()).map((l) => l.tipo)).toEqual(["senha_de_novo_ok"]);
    await plat.registrarSenhaDeNovo(sessao.hash, await reservar(plat, chave, "10.0.0.2"), false);

    const linhas = await eventos();
    expect(linhas.map((l) => l.tipo)).toEqual(["senha_de_novo_falhou", "senha_de_novo_ok"]);
    for (const linha of linhas) {
      expect(linha.conta_id).toBe(conta);
      expect(linha.empresa_id).toBe(empresa);
      expect(linha.ip).toBe("10.0.0.2");
      expect(linha.detalhe).toEqual({});
    }
  });

  it("A20b. hash de sessão inexistente, sessão encerrada, tentativa inexistente: nenhum evento", async () => {
    const plat = criarPlataforma(a.pool);
    const empresa = await semearEmpresa(a);
    const conta = await criarConta(a.dono, { email: "dona@salao.test", empresaId: empresa });
    const tentativa = await reservar(plat, sha256("dona@salao.test"), "10.0.0.2");

    await plat.registrarSenhaDeNovo(novoToken().hash, tentativa, true);
    expect(await eventos()).toHaveLength(0);

    const encerrada = await abrirSessaoDe(plat, conta, "10.0.0.1");
    expect(await plat.encerrarSessao(encerrada.hash)).toBe(true);
    await plat.registrarSenhaDeNovo(encerrada.hash, tentativa, true);
    expect(await eventos()).toHaveLength(0);

    const sessao = await abrirSessaoDe(plat, conta, "10.0.0.1");
    const inexistente = await donoQuery<{ id: string }>(a, "SELECT gen_random_uuid()::text AS id");
    await plat.registrarSenhaDeNovo(sessao.hash, inexistente[0]?.id ?? "", true);
    expect(await eventos()).toHaveLength(0);
  });

  it("A20c. duas contas com sessão; registrar com a sessão da segunda: o evento leva só a segunda conta", async () => {
    const plat = criarPlataforma(a.pool);
    const empresa = await semearEmpresa(a);
    const contaA = await criarConta(a.dono, { email: "a@salao.test", empresaId: empresa });
    const contaB = await criarConta(a.dono, { email: "b@salao.test", empresaId: empresa });
    await abrirSessaoDe(plat, contaA, "10.0.0.1");
    const sessaoB = await abrirSessaoDe(plat, contaB, "10.0.0.1");

    await plat.registrarSenhaDeNovo(
      sessaoB.hash,
      await reservar(plat, sha256("b@salao.test"), "10.0.0.2"),
      true,
    );
    const linhas = await eventos();
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.conta_id).toBe(contaB);
    expect(linhas[0]?.conta_id).not.toBe(contaA);
  });

  it("A20d. hash de sessão com 31 bytes: TypeError, sem ir ao banco", async () => {
    const plat = criarPlataforma(a.pool);
    await expect(
      plat.registrarSenhaDeNovo(Buffer.alloc(31), "00000000-0000-4000-8000-000000000001", true),
    ).rejects.toThrow(TypeError);
  });

  it("A20e. ok que não é booleano: TypeError, sem ir ao banco", async () => {
    const plat = criarPlataforma(a.pool);
    await expect(
      plat.registrarSenhaDeNovo(
        novoToken().hash,
        "00000000-0000-4000-8000-000000000001",
        "sim" as unknown as boolean,
      ),
    ).rejects.toThrow(TypeError);
  });
});
