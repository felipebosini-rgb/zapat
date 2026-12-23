import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ATOR_LINK_PUBLICO, ATOR_PAGAMENTO, ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { formatarRespostas, tamanhoDasRespostas } from "../src/dominio/respostas.ts";
import {
  type Ambiente,
  abrirAmbiente,
  cifradoDeTeste,
  comoDonoAtor,
  erroDe,
  fecharAmbiente,
  limparTudo,
  prepararCifra,
} from "./ajudantes/agenda.ts";
import { abrirApp } from "./ajudantes/banco.ts";
import { mundoDono } from "./ajudantes/modo-dono.ts";
import { semearMudanca } from "./ajudantes/mudancas.ts";
import { semearPergunta, semearResposta } from "./ajudantes/respostas.ts";
import { inserirConversaDireta, telefoneReal } from "./ajudantes/secretaria.ts";

/**
 * O banco das respostas guardadas e das perguntas ao dono (PR A, etapa 1): as regras que o banco
 * aplica sozinho (RLS, atores, máquina de estados, formas dos CHECKs, DELETE, relógio, teto de 4.000
 * letras, soma igual à do TypeScript) e a migração sobre uma base que já tem linhas.
 */

let a: Ambiente;

beforeAll(async () => {
  a = await abrirAmbiente(8);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

/** Uma transação como zapat_app, com o contexto da empresa e (se houver) do ator. Sempre fecha. */
async function comoApp<T>(
  empresa: EmpresaId | null,
  ator: string | null,
  fn: (c: pg.Client) => Promise<T>,
): Promise<T> {
  const c = await abrirApp();
  try {
    await c.query("BEGIN");
    if (empresa !== null) {
      await c.query("SELECT set_config('app.empresa_id', $1, true)", [empresa]);
    }
    if (ator !== null) {
      await c.query("SELECT set_config('app.ator_id', $1, true)", [ator]);
    }
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (erro) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw erro;
  } finally {
    await c.end();
  }
}

/** Uma conversa da secretária na empresa, com o telefone dado (o índice cego sai dele). */
async function conversaNa(
  empresa: EmpresaId,
  n: number,
): Promise<{ empresa: EmpresaId; id: string }> {
  const id = await inserirConversaDireta(a, empresa, { telefone: telefoneReal(n) });
  return { empresa, id };
}

const INSERIR_RESPOSTA = `INSERT INTO public.respostas_guardadas (empresa_id, pergunta, texto, criada_por)
  VALUES ($1, $2, $3, $4) RETURNING id`;

describe("RS-B1 isolamento: a empresa B não lê, altera nem grava na empresa A", () => {
  it("as duas tabelas: nada visível, nada muda, INSERT com empresa alheia recusado", async () => {
    const w = await mundoDono(a);
    const outra = await mundoDono(a);
    const resposta = await semearResposta(a, w.empresa, w.conta, {
      pergunta: "Tem estacionamento?",
      texto: "Sim.",
    });
    const conversa = await conversaNa(w.empresa, 1);
    const pergunta = await semearPergunta(a, conversa, "Aceita pix?");

    const lidas = await comoApp(outra.empresa, outra.conta, (c) =>
      c.query("SELECT id FROM public.respostas_guardadas WHERE id = $1", [resposta]),
    );
    expect(lidas.rows).toHaveLength(0);
    const perguntas = await comoApp(outra.empresa, outra.conta, (c) =>
      c.query("SELECT id FROM public.perguntas_ao_dono WHERE id = $1", [pergunta]),
    );
    expect(perguntas.rows).toHaveLength(0);

    const trocadas = await comoApp(outra.empresa, outra.conta, (c) =>
      c.query("UPDATE public.respostas_guardadas SET texto = 'invadido' WHERE id = $1", [resposta]),
    );
    expect(trocadas.rowCount).toBe(0);
    const decididas = await comoApp(outra.empresa, outra.conta, (c) =>
      c.query("UPDATE public.perguntas_ao_dono SET estado = 'dispensada' WHERE id = $1", [
        pergunta,
      ]),
    );
    expect(decididas.rowCount).toBe(0);

    const inseridaNaAlheia = await erroDe(
      comoApp(outra.empresa, outra.conta, (c) =>
        c.query(INSERIR_RESPOSTA, [w.empresa, "Outra?", "Não.", outra.conta]),
      ),
    );
    expect(inseridaNaAlheia).toMatchObject({ code: "42501" });
    // Recusada pela RLS (42501) ou pelo gatilho, que não acha a conversa alheia (23514).
    const inseridaPergunta = await erroDe(
      comoApp(outra.empresa, ATOR_SECRETARIA, (c) =>
        c.query(
          `INSERT INTO public.perguntas_ao_dono (empresa_id, conversa_id, telefone_indice, pergunta)
           VALUES ($1, $2, $3, $4)`,
          [
            w.empresa,
            conversa.id,
            Buffer.alloc(32, 1),
            cifradoDeTeste(w.empresa, "perguntas_ao_dono.pergunta", "Outra?"),
          ],
        ),
      ),
    );
    expect(["42501", "23514"]).toContain(inseridaPergunta.code);

    // Como dono, a empresa A segue igual.
    expect(
      await comoDonoAtor(a.dono, w.empresa, w.conta, async (c) => {
        const { rows } = await c.query<{ texto: string }>(
          "SELECT texto FROM public.respostas_guardadas WHERE id = $1",
          [resposta],
        );
        return rows[0]?.texto;
      }),
    ).toBe("Sim.");
  });
});

describe("RS-B2 atores: resposta só de pessoa, e quem cria é o ator", () => {
  it.each([
    ["ator de link (...001)", ATOR_LINK_PUBLICO as string, "42501"],
    ["ator de secretária (...002)", ATOR_SECRETARIA as string, "42501"],
    ["ator de pagamento (...004)", ATOR_PAGAMENTO as string, "42501"],
    ["sem ator", null, "42501"],
  ])("criar resposta com %s é recusado", async (_rotulo, ator, codigo) => {
    const w = await mundoDono(a);
    const erro = await erroDe(
      comoApp(w.empresa, ator, (c) =>
        c.query(INSERIR_RESPOSTA, [w.empresa, "P?", "T.", ator ?? w.conta]),
      ),
    );
    expect(erro).toMatchObject({ code: codigo });
  });

  it("criada_por diferente do ator é recusado (42501)", async () => {
    const w = await mundoDono(a);
    const erro = await erroDe(
      comoApp(w.empresa, w.conta, (c) =>
        c.query(INSERIR_RESPOSTA, [w.empresa, "P?", "T.", a.ator]),
      ),
    );
    expect(erro).toMatchObject({ code: "42501" });
  });

  it("pergunta criada por pessoa é recusada (42501)", async () => {
    const w = await mundoDono(a);
    const conversa = await conversaNa(w.empresa, 2);
    const erro = await erroDe(
      comoApp(w.empresa, w.conta, (c) =>
        c.query(
          `INSERT INTO public.perguntas_ao_dono (empresa_id, conversa_id, telefone_indice, pergunta)
           SELECT $1, c.id, c.telefone_indice, $3 FROM public.conversas c WHERE c.id = $2`,
          [
            w.empresa,
            conversa.id,
            cifradoDeTeste(w.empresa, "perguntas_ao_dono.pergunta", "Aceita pix?"),
          ],
        ),
      ),
    );
    expect(erro).toMatchObject({ code: "42501" });
  });

  it("pergunta decidida pelos atores de sistema é recusada (42501)", async () => {
    const w = await mundoDono(a);
    const conversa = await conversaNa(w.empresa, 3);
    const pergunta = await semearPergunta(a, conversa, "Aceita pix?");
    for (const ator of [ATOR_LINK_PUBLICO, ATOR_SECRETARIA, ATOR_PAGAMENTO] as const) {
      const erro = await erroDe(
        comoApp(w.empresa, ator, (c) =>
          c.query(
            `UPDATE public.perguntas_ao_dono SET estado = 'dispensada', decidida_por = $2, decidida_em = now()
              WHERE id = $1`,
            [pergunta, ator],
          ),
        ),
      );
      expect(erro).toMatchObject({ code: "42501" });
    }
  });
});

describe("RS-B3 máquina de estados da pergunta", () => {
  it("decidir de novo, voltar a esperando, e mudar a pergunta ou a conversa: todos recusados (23514)", async () => {
    const w = await mundoDono(a);
    const conversa = await conversaNa(w.empresa, 4);
    const outra = await conversaNa(w.empresa, 5);
    const pergunta = await semearPergunta(a, conversa, "Aceita pix?");

    const primeira = await comoApp(w.empresa, w.conta, (c) =>
      c.query(
        `UPDATE public.perguntas_ao_dono SET estado = 'dispensada', decidida_por = $2
          WHERE id = $1`,
        [pergunta, w.conta],
      ),
    );
    expect(primeira.rowCount).toBe(1);

    const duas = await erroDe(
      comoApp(w.empresa, w.conta, (c) =>
        c.query(
          "UPDATE public.perguntas_ao_dono SET estado = 'dispensada', decidida_por = $2 WHERE id = $1",
          [pergunta, w.conta],
        ),
      ),
    );
    expect(duas).toMatchObject({ code: "23514" });

    const voltar = await erroDe(
      comoApp(w.empresa, w.conta, (c) =>
        c.query("UPDATE public.perguntas_ao_dono SET estado = 'esperando' WHERE id = $1", [
          pergunta,
        ]),
      ),
    );
    expect(voltar).toMatchObject({ code: "23514" });

    for (const trocar of [
      "UPDATE public.perguntas_ao_dono SET pergunta = $2 WHERE id = $1",
      "UPDATE public.perguntas_ao_dono SET conversa_id = $2 WHERE id = $1",
    ]) {
      const valor = trocar.includes("conversa_id")
        ? outra.id
        : cifradoDeTeste(w.empresa, "perguntas_ao_dono.pergunta", "Outra?");
      const erro = await erroDe(
        comoDonoAtor(a.dono, w.empresa, w.conta, (c) => c.query(trocar, [pergunta, valor])),
      );
      expect(erro).toMatchObject({ code: "23514" });
    }
  });

  it("decidir e mudar a pergunta na mesma escrita: recusado (a identidade não muda)", async () => {
    const w = await mundoDono(a);
    const conversa = await conversaNa(w.empresa, 6);
    const pergunta = await semearPergunta(a, conversa, "Aceita pix?");
    // Como dono: o app nem tem GRANT na coluna pergunta (42501 antes do gatilho); aqui o gatilho é que recusa.
    const erro = await erroDe(
      comoDonoAtor(a.dono, w.empresa, w.conta, (c) =>
        c.query(
          `UPDATE public.perguntas_ao_dono SET estado = 'dispensada', decidida_por = $2, pergunta = $3
            WHERE id = $1`,
          [pergunta, w.conta, cifradoDeTeste(w.empresa, "perguntas_ao_dono.pergunta", "Outra?")],
        ),
      ),
    );
    expect(erro).toMatchObject({ code: "23514" });
  });

  it("pergunta de outro telefone (telefone_indice diferente da conversa) é recusada (23514)", async () => {
    const w = await mundoDono(a);
    const conversa = await conversaNa(w.empresa, 7);
    const erro = await erroDe(
      comoApp(w.empresa, ATOR_SECRETARIA, (c) =>
        c.query(
          `INSERT INTO public.perguntas_ao_dono (empresa_id, conversa_id, telefone_indice, pergunta)
           VALUES ($1, $2, $3, $4)`,
          [
            w.empresa,
            conversa.id,
            Buffer.alloc(32, 7),
            cifradoDeTeste(w.empresa, "perguntas_ao_dono.pergunta", "Aceita pix?"),
          ],
        ),
      ),
    );
    expect(erro).toMatchObject({ code: "23514" });
  });
});

/** Uma forma da pergunta: o que a linha leva (os demais campos ficam nulos). */
interface Forma {
  readonly estado: string;
  readonly decidida_por?: boolean;
  readonly decidida_em?: boolean;
  readonly guardou?: boolean | null;
  readonly resposta?: boolean;
  readonly entrega_conversa?: boolean;
  readonly entrega_seq?: boolean;
  readonly telefone?: number;
  readonly cifrada?: boolean;
  /** Tamanho em bytes da pergunta cifrada (byte 0x01 na frente). */
  readonly tamanho?: number;
}

/**
 * As formas dos CHECKs de estado, testadas com o gatilho de validação desligado (senão ele recusa
 * antes do CHECK). Uma transação do dono que termina em ROLLBACK; cada caso tem o seu SAVEPOINT.
 */
describe("RS-B4 formas de cada estado (CHECK), cada campo nulo e cada proibido", () => {
  const CASOS: ReadonlyArray<readonly [string, Forma, string | null]> = [
    ["esperando, sem decisão", { estado: "esperando" }, null],
    [
      "esperando com decidida_por",
      { estado: "esperando", decidida_por: true },
      "perguntas_ao_dono_forma_esperando",
    ],
    [
      "esperando com decidida_em",
      { estado: "esperando", decidida_em: true },
      "perguntas_ao_dono_forma_esperando",
    ],
    [
      "esperando com guardou",
      { estado: "esperando", guardou: false },
      "perguntas_ao_dono_forma_esperando",
    ],
    [
      "esperando com resposta",
      { estado: "esperando", resposta: true },
      "perguntas_ao_dono_forma_esperando",
    ],
    [
      "esperando com entrega",
      { estado: "esperando", entrega_conversa: true, entrega_seq: true },
      "perguntas_ao_dono_forma_esperando",
    ],
    [
      "respondida, guardou e resposta",
      {
        estado: "respondida",
        decidida_por: true,
        decidida_em: true,
        guardou: true,
        resposta: true,
      },
      null,
    ],
    [
      "respondida, não guardou e entregue",
      {
        estado: "respondida",
        decidida_por: true,
        decidida_em: true,
        guardou: false,
        entrega_conversa: true,
        entrega_seq: true,
      },
      null,
    ],
    [
      "respondida sem decidida_por",
      { estado: "respondida", decidida_em: true, guardou: true, resposta: true },
      "perguntas_ao_dono_forma_respondida",
    ],
    [
      "respondida sem decidida_em",
      { estado: "respondida", decidida_por: true, guardou: true, resposta: true },
      "perguntas_ao_dono_forma_respondida",
    ],
    [
      "respondida sem guardou",
      {
        estado: "respondida",
        decidida_por: true,
        decidida_em: true,
        guardou: null,
        resposta: true,
      },
      "perguntas_ao_dono_forma_respondida",
    ],
    [
      "respondida, guardou sem resposta",
      { estado: "respondida", decidida_por: true, decidida_em: true, guardou: true },
      "perguntas_ao_dono_forma_respondida",
    ],
    [
      "respondida, resposta sem guardou",
      {
        estado: "respondida",
        decidida_por: true,
        decidida_em: true,
        guardou: false,
        resposta: true,
        entrega_conversa: true,
        entrega_seq: true,
      },
      "perguntas_ao_dono_forma_respondida",
    ],
    [
      "respondida, não guardou e sem entrega",
      { estado: "respondida", decidida_por: true, decidida_em: true, guardou: false },
      "perguntas_ao_dono_forma_respondida",
    ],
    ["dispensada, limpa", { estado: "dispensada", decidida_por: true, decidida_em: true }, null],
    [
      "dispensada sem decidida_por",
      { estado: "dispensada", decidida_em: true },
      "perguntas_ao_dono_forma_dispensada",
    ],
    [
      "dispensada sem decidida_em",
      { estado: "dispensada", decidida_por: true },
      "perguntas_ao_dono_forma_dispensada",
    ],
    [
      "dispensada com guardou",
      { estado: "dispensada", decidida_por: true, decidida_em: true, guardou: false },
      "perguntas_ao_dono_forma_dispensada",
    ],
    [
      "dispensada com resposta",
      { estado: "dispensada", decidida_por: true, decidida_em: true, resposta: true },
      "perguntas_ao_dono_forma_dispensada",
    ],
    [
      "dispensada com entrega",
      {
        estado: "dispensada",
        decidida_por: true,
        decidida_em: true,
        entrega_conversa: true,
        entrega_seq: true,
      },
      "perguntas_ao_dono_forma_dispensada",
    ],
    [
      "entrega sem sequência",
      {
        estado: "respondida",
        decidida_por: true,
        decidida_em: true,
        guardou: true,
        resposta: true,
        entrega_conversa: true,
      },
      "perguntas_ao_dono_entrega_completa",
    ],
    [
      "sequência sem entrega",
      {
        estado: "respondida",
        decidida_por: true,
        decidida_em: true,
        guardou: true,
        resposta: true,
        entrega_seq: true,
      },
      "perguntas_ao_dono_entrega_completa",
    ],
    ["estado desconhecido", { estado: "outro" }, "perguntas_ao_dono_estado_valido"],
    [
      "telefone com 31 bytes",
      { estado: "esperando", telefone: 31 },
      "perguntas_ao_dono_telefone_indice_32",
    ],
    [
      "pergunta sem o byte 0x01",
      { estado: "esperando", cifrada: false },
      "perguntas_ao_dono_pergunta_cifrada",
    ],
    ["pergunta cifrada de 633 bytes (o máximo)", { estado: "esperando", tamanho: 633 }, null],
    [
      "pergunta cifrada de 634 bytes",
      { estado: "esperando", tamanho: 634 },
      "perguntas_ao_dono_pergunta_cifrada",
    ],
  ];

  it("cada forma: a válida passa; cada inválida recusa com o CHECK dela (23514)", async () => {
    const w = await mundoDono(a);
    await prepararCifra(w.empresa);
    const conversa = await conversaNa(w.empresa, 8);
    const resposta = await semearResposta(a, w.empresa, w.conta, { pergunta: "P?", texto: "T." });
    const mensagem = randomUUID();
    const falhas: string[] = [];

    // Como dono (o gatilho e o CHECK são do banco; o dono pode desligar o gatilho desta tabela).
    const c = a.dono;
    try {
      await c.query("BEGIN");
      await c.query(
        "SELECT set_config('app.empresa_id', $1, true), set_config('app.ator_id', $2, true)",
        [w.empresa, ATOR_SECRETARIA],
      );
      await c.query(
        "ALTER TABLE public.perguntas_ao_dono DISABLE TRIGGER perguntas_ao_dono_1_valida",
      );
      await c.query("ALTER TABLE public.mensagens DISABLE TRIGGER mensagens_1_valida");
      await c.query(
        `INSERT INTO public.mensagens (id, empresa_id, conversa_id, seq, autor, texto)
         VALUES ($1, $2, $3, 1, 'secretaria', $4)`,
        [mensagem, w.empresa, conversa.id, cifradoDeTeste(w.empresa, "mensagens.texto", "Sim.")],
      );
      for (const [rotulo, f, esperado] of CASOS) {
        await c.query("SAVEPOINT caso");
        const cifrado =
          f.cifrada === false
            ? Buffer.concat([Buffer.from([0x02]), Buffer.alloc(40, 1)])
            : f.tamanho !== undefined
              ? Buffer.concat([Buffer.from([0x01]), Buffer.alloc(f.tamanho - 1, 1)])
              : cifradoDeTeste(w.empresa, "perguntas_ao_dono.pergunta", "Aceita pix?");
        const erro = await c
          .query(
            `INSERT INTO public.perguntas_ao_dono
               (empresa_id, conversa_id, telefone_indice, pergunta, estado, decidida_por, decidida_em,
                guardou, resposta_id, entregue_conversa_id, entregue_seq)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [
              w.empresa,
              conversa.id,
              Buffer.alloc(f.telefone ?? 32, 1),
              cifrado,
              f.estado,
              f.decidida_por === true ? ATOR_SECRETARIA : null,
              f.decidida_em === true ? new Date() : null,
              f.guardou === undefined ? null : f.guardou,
              f.resposta === true ? resposta : null,
              f.entrega_conversa === true ? conversa.id : null,
              f.entrega_seq === true ? 1 : null,
            ],
          )
          .then(() => null)
          .catch((e: { code?: string; constraint?: string }) => e);
        if (esperado === null && erro !== null) {
          falhas.push(`${rotulo}: devia passar e recusou ${erro.code} ${erro.constraint ?? ""}`);
        } else if (esperado !== null && erro === null) {
          falhas.push(`${rotulo}: devia recusar com ${esperado} e passou`);
        } else if (esperado !== null && (erro?.code !== "23514" || erro?.constraint !== esperado)) {
          falhas.push(
            `${rotulo}: recusou com ${erro?.code} ${erro?.constraint ?? ""}, esperado ${esperado}`,
          );
        }
        await c.query("ROLLBACK TO SAVEPOINT caso");
      }
      await c.query("ROLLBACK");
    } catch (erro) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw erro;
    }
    expect(falhas).toEqual([]);
  });
});

describe("RS-B9 gatilhos: o que o gatilho recusa além do que o CHECK recusa", () => {
  it("uma escrita que deixa a pergunta esperando (sem decidir) é recusada (23514)", async () => {
    const w = await mundoDono(a);
    const conversa = await conversaNa(w.empresa, 11);
    const pergunta = await semearPergunta(a, conversa, "Aceita pix?");
    const erro = await erroDe(
      comoApp(w.empresa, w.conta, (c) =>
        c.query("UPDATE public.perguntas_ao_dono SET estado = 'esperando' WHERE id = $1", [
          pergunta,
        ]),
      ),
    );
    expect(erro).toMatchObject({ code: "23514" });
  });

  it.each([
    ["pergunta", "pergunta", "bytea"],
    ["conversa", "conversa_id", "uuid"],
    ["criada_em", "criada_em", "timestamptz"],
    ["telefone", "telefone_indice", "bytea"],
  ])(
    "decidir e mudar a identidade (%s) na mesma escrita, como dono: recusado (23514)",
    async (_r, coluna, tipo) => {
      const w = await mundoDono(a);
      const conversa = await conversaNa(w.empresa, 12);
      const outra = await conversaNa(w.empresa, 13);
      const pergunta = await semearPergunta(a, conversa, "Aceita pix?");
      const novo =
        coluna === "pergunta"
          ? cifradoDeTeste(w.empresa, "perguntas_ao_dono.pergunta", "Outra?")
          : coluna === "conversa_id"
            ? outra.id
            : coluna === "criada_em"
              ? new Date("2001-01-01T00:00:00Z")
              : Buffer.alloc(32, 9);
      const erro = await erroDe(
        comoDonoAtor(a.dono, w.empresa, w.conta, (c) =>
          c.query(
            `UPDATE public.perguntas_ao_dono SET estado = 'dispensada', decidida_por = $2, ${coluna} = $3::${tipo}
            WHERE id = $1`,
            [pergunta, w.conta, novo],
          ),
        ),
      );
      expect(erro).toMatchObject({ code: "23514" });
    },
  );

  it("decidida_por de outra pessoa, e alterada_por de outra pessoa: recusados (42501)", async () => {
    const w = await mundoDono(a);
    const conversa = await conversaNa(w.empresa, 14);
    const pergunta = await semearPergunta(a, conversa, "Aceita pix?");
    const decidida = await erroDe(
      comoDonoAtor(a.dono, w.empresa, w.conta, (c) =>
        c.query(
          "UPDATE public.perguntas_ao_dono SET estado = 'dispensada', decidida_por = $2 WHERE id = $1",
          [pergunta, a.ator],
        ),
      ),
    );
    expect(decidida).toMatchObject({ code: "42501" });

    const resposta = await semearResposta(a, w.empresa, w.conta, { pergunta: "P?", texto: "T." });
    const alterada = await erroDe(
      comoDonoAtor(a.dono, w.empresa, w.conta, (c) =>
        c.query(
          "UPDATE public.respostas_guardadas SET texto = 'T2.', alterada_por = $2 WHERE id = $1",
          [resposta, a.ator],
        ),
      ),
    );
    expect(alterada).toMatchObject({ code: "42501" });
  });
});

describe("RS-B5 DELETE e relógio", () => {
  it("DELETE pelo app nas duas tabelas: 42501", async () => {
    const w = await mundoDono(a);
    const resposta = await semearResposta(a, w.empresa, w.conta, { pergunta: "P?", texto: "T." });
    const conversa = await conversaNa(w.empresa, 9);
    const pergunta = await semearPergunta(a, conversa, "Aceita pix?");
    expect(
      await erroDe(
        comoApp(w.empresa, w.conta, (c) =>
          c.query("DELETE FROM public.respostas_guardadas WHERE id = $1", [resposta]),
        ),
      ),
    ).toMatchObject({ code: "42501" });
    expect(
      await erroDe(
        comoApp(w.empresa, ATOR_SECRETARIA, (c) =>
          c.query("DELETE FROM public.perguntas_ao_dono WHERE id = $1", [pergunta]),
        ),
      ),
    ).toMatchObject({ code: "42501" });
  });

  it("criada_em, alterada_em e decidida_em mandadas no passado são gravadas com a hora do banco", async () => {
    const w = await mundoDono(a);
    const passado = new Date("2001-01-01T00:00:00Z");
    const id = await comoApp(w.empresa, w.conta, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO public.respostas_guardadas (empresa_id, pergunta, texto, criada_por, criada_em)
         VALUES ($1, 'P?', 'T.', $2, $3) RETURNING id`,
        [w.empresa, w.conta, passado],
      );
      return String(rows[0]?.id);
    });
    const recente = await comoApp(w.empresa, w.conta, async (c) => {
      await c.query(
        "UPDATE public.respostas_guardadas SET texto = 'T2.', alterada_por = $2, alterada_em = $3 WHERE id = $1",
        [id, w.conta, passado],
      );
      const { rows } = await c.query<{ criada_recente: boolean; alterada_recente: boolean }>(
        `SELECT criada_em > now() - interval '5 minutes' AS criada_recente,
                alterada_em > now() - interval '5 minutes' AS alterada_recente
           FROM public.respostas_guardadas WHERE id = $1`,
        [id],
      );
      return rows[0];
    });
    // O relógio do banco vale: a data mandada (2001) é trocada pela hora de agora.
    expect(recente).toMatchObject({ criada_recente: true, alterada_recente: true });

    const conversa = await conversaNa(w.empresa, 10);
    const pergunta = await semearPergunta(a, conversa, "Aceita pix?");
    const decidida = await comoApp(w.empresa, w.conta, async (c) => {
      await c.query(
        "UPDATE public.perguntas_ao_dono SET estado = 'dispensada', decidida_por = $2, decidida_em = $3 WHERE id = $1",
        [pergunta, w.conta, passado],
      );
      const { rows } = await c.query<{ recente: boolean }>(
        "SELECT decidida_em > now() - interval '5 minutes' AS recente FROM public.perguntas_ao_dono WHERE id = $1",
        [pergunta],
      );
      return rows[0];
    });
    expect(decidida).toMatchObject({ recente: true });
  });
});

describe("RS-B6 teto de 4.000 letras no banco", () => {
  const SEIS_DE_TEXTO = (n: number, p: number, t: number): { pergunta: string; texto: string } => ({
    pergunta: `${"p".repeat(p - String(n).length)}${n}`,
    texto: "t".repeat(t),
  });

  it("soma exata de 4.000 aceita; 4.001 recusada com respostas_guardadas_teto, nada gravado", async () => {
    const w = await mundoDono(a);
    for (let i = 1; i <= 4; i += 1) {
      const r = SEIS_DE_TEXTO(i, 200, 600);
      await semearResposta(a, w.empresa, w.conta, r);
    }
    const quinta = SEIS_DE_TEXTO(5, 100, 570);
    await semearResposta(a, w.empresa, w.conta, quinta);
    const contagem = (): Promise<number> =>
      comoDonoAtor(a.dono, w.empresa, w.conta, async (c) => {
        const { rows } = await c.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM public.respostas_guardadas",
        );
        return rows[0]?.n ?? 0;
      });
    expect(await contagem()).toBe(5);
    const sexta = SEIS_DE_TEXTO(6, 100, 571);
    const erro = await erroDe(
      comoApp(w.empresa, w.conta, (c) =>
        c.query(INSERIR_RESPOSTA, [w.empresa, sexta.pergunta, sexta.texto, w.conta]),
      ),
    );
    expect(erro).toMatchObject({ code: "23514", constraint: "respostas_guardadas_teto" });
    expect(await contagem()).toBe(5);
  });

  it("uma resposta desativada não conta; reativá-la estoura", async () => {
    const w = await mundoDono(a);
    for (let i = 1; i <= 4; i += 1) {
      await semearResposta(a, w.empresa, w.conta, SEIS_DE_TEXTO(i, 200, 600));
    }
    const inativa = await semearResposta(a, w.empresa, w.conta, {
      ...SEIS_DE_TEXTO(5, 100, 570),
      ativa: false,
    });
    await semearResposta(a, w.empresa, w.conta, SEIS_DE_TEXTO(6, 100, 570));
    const reativar = await erroDe(
      comoApp(w.empresa, w.conta, (c) =>
        c.query(
          "UPDATE public.respostas_guardadas SET ativa = true, alterada_por = $2 WHERE id = $1",
          [inativa, w.conta],
        ),
      ),
    );
    expect(reativar).toMatchObject({ code: "23514", constraint: "respostas_guardadas_teto" });
  });

  it("app.tamanho_das_respostas() é igual ao tamanhoDasRespostas do TypeScript (acento, quebra, emoji)", async () => {
    const w = await mundoDono(a);
    const listaAtiva = [
      { pergunta: "Aceita cartão?", texto: "Sim, à vista 👍🏽 e no crédito.\nAceitamos PIX." },
      { pergunta: "Tem estacionamento? 👨‍👩‍👧", texto: "Sim." },
      { pergunta: "Até às 18h", texto: "Atendemos até às 18h, de segunda a sábado." },
    ];
    for (const r of listaAtiva) {
      await semearResposta(a, w.empresa, w.conta, r);
    }
    await semearResposta(a, w.empresa, w.conta, {
      pergunta: "Inativa",
      texto: "Não conta.",
      ativa: false,
    });
    const noBanco = await comoApp(w.empresa, w.conta, async (c) => {
      const { rows } = await c.query<{ t: number }>("SELECT app.tamanho_das_respostas() AS t");
      return rows[0]?.t;
    });
    expect(noBanco).toBe(tamanhoDasRespostas(listaAtiva));
    expect(formatarRespostas(listaAtiva)).toContain("👨‍👩‍👧");
    expect(noBanco).toBe([...formatarRespostas(listaAtiva)].length);
  });
});

describe("RS-B7 CHECKs de texto e pergunta da resposta", () => {
  it.each([
    ["pergunta com espaço nas pontas", "  P?  ", "T.", "respostas_guardadas_pergunta_valida"],
    ["pergunta com quebra de linha", "P\n?", "T.", "respostas_guardadas_pergunta_valida"],
    ["pergunta de 201 letras", "p".repeat(201), "T.", "respostas_guardadas_pergunta_valida"],
    ["texto vazio", "P?", "", "respostas_guardadas_texto_valido"],
    ["texto de 601 letras", "P?", "t".repeat(601), "respostas_guardadas_texto_valido"],
  ])("recusa %s (23514)", async (_rotulo, pergunta, texto, constraint) => {
    const w = await mundoDono(a);
    const erro = await erroDe(
      comoApp(w.empresa, w.conta, (c) =>
        c.query(INSERIR_RESPOSTA, [w.empresa, pergunta, texto, w.conta]),
      ),
    );
    expect(erro).toMatchObject({ code: "23514", constraint });
  });
});

// ---------------------------------------------------------------------------------------------
// A migração sobre uma base que já tem linhas (como dono, numa transação que termina em ROLLBACK)
// ---------------------------------------------------------------------------------------------

describe("RS-B8 migração sobre base com dados", () => {
  const MIGRACAO = readFileSync(
    new URL("../db/migracoes/20270112000001_respostas_guardadas.sql", import.meta.url),
    "utf8",
  );

  /** O trecho `migrate:up` do próprio arquivo (o que o dbmate roda). */
  function trechoUp(): string {
    const inicio = MIGRACAO.indexOf("-- migrate:up") + "-- migrate:up".length;
    const fim = MIGRACAO.indexOf("-- migrate:down");
    return MIGRACAO.slice(inicio, fim);
  }

  it("as linhas antigas continuam válidas, e os tipos e letras novos passam nos CHECKs", async () => {
    const w = await mundoDono(a);
    // Linhas dos tipos antigos (acoes_dono, mudancas_config e referencias_dono), gravadas agora.
    await semearMudanca(a, {
      empresa: w.empresa,
      conta: w.conta,
      tipo: "mudar_atendimento",
      itens: [
        {
          alvo: "empresa",
          antes: { endereco: null },
          depois: { endereco: "Rua A, 10" },
        },
      ],
    });
    const conversaDono = await comoDonoAtor(a.dono, w.empresa, w.conta, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        "SELECT conversa_dono_id AS id FROM public.acoes_dono WHERE empresa_id = $1 LIMIT 1",
        [w.empresa],
      );
      return String(rows[0]?.id);
    });
    await comoDonoAtor(a.dono, w.empresa, w.conta, async (c) => {
      await c.query(
        `INSERT INTO public.referencias_dono (empresa_id, conversa_dono_id, codigo, tipo, alvo_id)
         VALUES ($1, $2, 'C1', 'conversa', $3)`,
        [w.empresa, conversaDono, randomUUID()],
      );
    });
    const contar = (sql: string): Promise<number> =>
      comoDonoAtor(a.dono, w.empresa, w.conta, async (c) => {
        const { rows } = await c.query<{ n: number }>(sql);
        return rows[0]?.n ?? 0;
      });
    const antes = {
      acoes: await contar("SELECT count(*)::int AS n FROM public.acoes_dono"),
      mudancas: await contar("SELECT count(*)::int AS n FROM public.mudancas_config"),
      referencias: await contar("SELECT count(*)::int AS n FROM public.referencias_dono"),
    };
    expect(antes.mudancas).toBeGreaterThan(0);

    // Desfaz o que a migração criou, volta os CHECKs aos de antes e roda a migração de verdade.
    const c = a.dono;
    try {
      await c.query("BEGIN");
      await c.query(
        "SELECT set_config('app.empresa_id', $1, true), set_config('app.ator_id', $2, true)",
        [w.empresa, w.conta],
      );
      await c.query(`
        DROP TABLE public.perguntas_ao_dono;
        DROP TABLE public.respostas_guardadas;
        DROP FUNCTION app.perguntas_ao_dono_valida();
        DROP FUNCTION app.respostas_guardadas_valida();
        DROP FUNCTION app.respostas_guardadas_teto();
        DROP FUNCTION app.tamanho_das_respostas();
        ALTER TABLE public.acoes_dono DROP CONSTRAINT acoes_dono_tipo_valido,
          ADD CONSTRAINT acoes_dono_tipo_valido CHECK (tipo IN (
            'bloquear', 'desbloquear', 'marcar', 'remarcar', 'cancelar', 'aprovar_orcamento',
            'recusar_orcamento', 'liberar_conversa',
            'mudar_preco', 'criar_servico', 'mudar_servico', 'mudar_horario',
            'mudar_desconto', 'mudar_informacao', 'mudar_atendimento',
            'criar_servicos', 'mudar_equipe', 'mudar_perguntas', 'ligar_secretaria'));
        ALTER TABLE public.mudancas_config DROP CONSTRAINT mudancas_config_tipo_valido,
          ADD CONSTRAINT mudancas_config_tipo_valido CHECK (tipo IN (
            'mudar_preco', 'criar_servico', 'mudar_servico', 'mudar_horario',
            'mudar_desconto', 'mudar_informacao', 'mudar_atendimento',
            'criar_servicos', 'mudar_equipe', 'mudar_perguntas', 'ligar_secretaria'));
        ALTER TABLE public.referencias_dono DROP CONSTRAINT referencias_dono_codigo_valido,
          ADD CONSTRAINT referencias_dono_codigo_valido CHECK (codigo ~ '^[PSABOC][1-9][0-9]{0,2}$'),
          DROP CONSTRAINT referencias_dono_tipo_valido,
          ADD CONSTRAINT referencias_dono_tipo_valido CHECK (tipo IN (
            'profissional', 'servico', 'agendamento', 'bloqueio', 'orcamento', 'conversa')),
          DROP CONSTRAINT referencias_dono_letra_do_tipo,
          ADD CONSTRAINT referencias_dono_letra_do_tipo CHECK (left(codigo, 1) = CASE tipo
            WHEN 'profissional' THEN 'P' WHEN 'servico' THEN 'S' WHEN 'agendamento' THEN 'A'
            WHEN 'bloqueio' THEN 'B' WHEN 'orcamento' THEN 'O' WHEN 'conversa' THEN 'C' END);
      `);
      await c.query(trechoUp());

      const { rows: definicoes } = await c.query<{ nome: string; def: string }>(
        `SELECT conname AS nome, pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE conname IN ('acoes_dono_tipo_valido', 'mudancas_config_tipo_valido', 'referencias_dono_tipo_valido')`,
      );
      for (const linha of definicoes) {
        expect(linha.def).toMatch(/guardar_resposta|pergunta/);
      }

      const { rows: depois } = await c.query<{ tabela: string; n: number }>(
        `SELECT 'acoes' AS tabela, count(*)::int AS n FROM public.acoes_dono
         UNION ALL SELECT 'mudancas', count(*)::int FROM public.mudancas_config
         UNION ALL SELECT 'referencias', count(*)::int FROM public.referencias_dono`,
      );
      const contagem = Object.fromEntries(depois.map((r) => [r.tabela, r.n]));
      expect(contagem).toEqual({
        acoes: antes.acoes,
        mudancas: antes.mudancas,
        referencias: antes.referencias,
      });

      await c.query("SAVEPOINT letras");
      await c.query(
        "INSERT INTO public.referencias_dono (empresa_id, conversa_dono_id, codigo, tipo, alvo_id) SELECT empresa_id, conversa_dono_id, 'Q1', 'pergunta', gen_random_uuid() FROM public.referencias_dono LIMIT 1",
      );
      await c.query("ROLLBACK TO SAVEPOINT letras");
      await c.query("SAVEPOINT letras2");
      const errado = await c
        .query(
          "INSERT INTO public.referencias_dono (empresa_id, conversa_dono_id, codigo, tipo, alvo_id) SELECT empresa_id, conversa_dono_id, 'Q2', 'profissional', gen_random_uuid() FROM public.referencias_dono LIMIT 1",
        )
        .then(() => null)
        .catch((e: { code?: string; constraint?: string }) => e);
      expect(errado).toMatchObject({ code: "23514", constraint: "referencias_dono_letra_do_tipo" });
      await c.query("ROLLBACK TO SAVEPOINT letras2");
      await c.query("ROLLBACK");
    } catch (erro) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw erro;
    }
  });
});
