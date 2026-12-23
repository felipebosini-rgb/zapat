import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cancelar, editarProfissionalComServicos } from "../src/db/agenda.ts";
import { comCanalDeAuditoria } from "../src/db/canal-auditoria.ts";
import { obterCofre } from "../src/db/chaves.ts";
import type { ComEmpresa, OpcoesComEmpresa, Transacao } from "../src/db/com-empresa.ts";
import { alterarServico, salvarEmpresa, substituirHorarios } from "../src/db/configuracao.ts";
import { criarModoDonoAcoes, type EntradaMudanca } from "../src/db/modo-dono-acoes.ts";
import type { VezDono } from "../src/db/modo-dono-conversas.ts";
import { criarMudancasConfig } from "../src/db/mudancas-config.ts";
import { criarOrcamentosPainel } from "../src/db/orcamentos-painel.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  ACAO_VALIDADE_MINUTOS,
  FECHO_DO_RESUMO,
  TEXTO_ACAO_INTERROMPIDA,
  textoDaFalha,
  textoDoSucesso,
} from "../src/dominio/modo-dono.ts";
import type { ItemMudanca, TipoMudanca } from "../src/dominio/mudancas.ts";
import {
  type Ambiente,
  abrirAmbiente,
  abrirTransacaoApp,
  cifradoDeTeste,
  comoDonoAtor,
  diaDeHoje,
  esperarBloqueioPor,
  fecharAmbiente,
  inserirAgendamento,
  limparTudo,
  pidDe,
  semearProfissional,
  semearServico,
  sp,
} from "./ajudantes/agenda.ts";
import { darNomeAtendente } from "./ajudantes/ligar.ts";
import {
  abrirConversaDono,
  type CenaDono,
  cenaDono,
  envelhecerAcao,
  lerComoConta,
  mundoDono,
  preparoOk,
  semearConta,
  vezDono,
} from "./ajudantes/modo-dono.ts";

/**
 * Fatia 2.1c-1 (PR A, MP-E e MP-K): a ação de mudança, preparada por `prepararMudanca` e executada
 * por `executarAcao` (sem laço e sem modelo), com as travas de concorrência no PostgreSQL real.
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

const RESUMO = "Mudar o preço de Corte de R$ 50,00 para R$ 55,00.";
const ROTULO = "Corte: R$ 55,00";
const EXTRA_CARACTERES = [...` ${FECHO_DO_RESUMO}`].length;
const EXTRA_BYTES = Buffer.byteLength(` ${FECHO_DO_RESUMO}`, "utf8");

type Linha = Record<string, unknown>;

/** Um mundo de mudanças: a cena do Modo Dono (Corte de R$ 50,00), a vez de um turno e as ações. */
interface Mundo {
  readonly c: CenaDono;
  readonly ctx: VezDono;
}

async function mundo(): Promise<Mundo> {
  const c = await cenaDono(a);
  const ctx = await vezDono(c, await abrirConversaDono(c));
  return { c, ctx };
}

function precoCorte(de: number, para: number, c: CenaDono): EntradaMudanca {
  const itens: ItemMudanca[] = [
    {
      alvo: "servico",
      id: c.servico,
      nome: "Corte",
      antes: { precoCentavos: de },
      depois: { precoCentavos: para },
    },
  ];
  return { tipo: "mudar_preco", itens, resumo: RESUMO, rotulo: ROTULO };
}

async function consulta<T extends Linha>(
  m: Mundo,
  sql: string,
  valores: unknown[] = [],
): Promise<T[]> {
  return lerComoConta<T>(a, m.c.empresa, m.c.conta, sql, valores);
}

async function painel(m: Mundo, sql: string, valores: unknown[] = []): Promise<void> {
  await comoDonoAtor(a.dono, m.c.empresa, m.c.conta, async (q) => {
    await q.query(sql, valores);
  });
}

async function preco(m: Mundo, id: string = m.c.servico): Promise<number> {
  const r = await consulta<{ preco_centavos: number }>(
    m,
    "SELECT preco_centavos FROM public.servicos WHERE id = $1",
    [id],
  );
  return Number(r[0]?.preco_centavos);
}

async function contar(
  m: Mundo,
  tabela: "mudancas_config" | "avisos_email" | "acoes_dono",
): Promise<number> {
  const r = await consulta<{ n: number }>(m, `SELECT count(*)::int AS n FROM public.${tabela}`);
  return Number(r[0]?.n);
}

async function estadoDaAcao(m: Mundo, acaoId: string): Promise<Linha | undefined> {
  const r = await consulta<Linha>(
    m,
    "SELECT estado, resultado, alvo_id FROM public.acoes_dono WHERE id = $1",
    [acaoId],
  );
  return r[0];
}

async function preparar(m: Mundo, e: EntradaMudanca) {
  return preparoOk(await m.c.m.acoes.prepararMudanca(m.ctx, e));
}

const executar = (m: Mundo, acaoId: string, ctx: VezDono = m.ctx) =>
  m.c.m.acoes.executarAcao(ctx, acaoId);

/** Executa e exige o caminho de sucesso (o tipo do resultado fica estreito para ler o texto). */
async function executarOk(m: Mundo, acaoId: string) {
  const r = await executar(m, acaoId);
  if (!r.ok) {
    throw new Error("executar recusado");
  }
  return r;
}

/** Dono de outra empresa, para as cifras de teste (MP-E15) e a fronteira de MP-K6. */
async function outraEmpresa(): Promise<EmpresaId> {
  return (await mundoDono(a)).empresa;
}

/** Troca um dos campos cifrados da ação por texto cifrado com a chave de outra empresa. */
async function adulterarAcao(
  m: Mundo,
  acaoId: string,
  campo: "dados" | "resumo",
  valor: Buffer,
): Promise<void> {
  await comoDonoAtor(a.dono, m.c.empresa, m.c.conta, async (q) => {
    // A ação é imutável para o app: o gatilho de transição sai só dentro desta transação.
    await q.query("ALTER TABLE public.acoes_dono DISABLE TRIGGER acoes_dono_2_transicao");
    if (campo === "dados") {
      await q.query("UPDATE public.acoes_dono SET dados = $2 WHERE id = $1", [acaoId, valor]);
    } else {
      await q.query("UPDATE public.acoes_dono SET resumo = $2 WHERE id = $1", [acaoId, valor]);
    }
    await q.query("ALTER TABLE public.acoes_dono ENABLE TRIGGER acoes_dono_2_transicao");
  });
}

/** Uma trava de espera manual: a promessa libera quando `liberar` é chamada. */
function adiado(): { readonly promessa: Promise<void>; readonly liberar: () => void } {
  let liberar: () => void = () => undefined;
  const promessa = new Promise<void>((r) => {
    liberar = r;
  });
  return { promessa, liberar };
}

/** O `comEmpresa` real com um espião no `tx`: `marca.inseriu` quando a transação grava a mudança. */
function espiao(tx: Transacao, marca: { inseriu: boolean }, falharEm?: string): Transacao {
  return {
    query: <L extends Linha = Linha>(texto: string, valores?: readonly unknown[]) => {
      if (falharEm !== undefined && texto.includes(falharEm)) {
        throw new Error("queda forçada");
      }
      if (texto.includes("INSERT INTO public.mudancas_config")) {
        marca.inseriu = true;
      }
      return tx.query<L>(texto, valores);
    },
  };
}

/** Queda antes do COMMIT: a transação que gravou a mudança lança no fim (nada fica). */
const comQuedaAntesDoCommit: ComEmpresa = async <T>(
  empresaId: EmpresaId,
  fn: (tx: Transacao) => Promise<T>,
  opcoes?: OpcoesComEmpresa,
): Promise<T> =>
  a.comEmpresa(
    empresaId,
    async (tx) => {
      const marca = { inseriu: false };
      const out = await fn(espiao(tx, marca));
      if (marca.inseriu) {
        throw new Error("queda antes do COMMIT");
      }
      return out;
    },
    opcoes,
  );

/** Queda depois do COMMIT: a transação termina e só a resposta se perde. */
const comQuedaDepoisDoCommit: ComEmpresa = async <T>(
  empresaId: EmpresaId,
  fn: (tx: Transacao) => Promise<T>,
  opcoes?: OpcoesComEmpresa,
): Promise<T> => {
  const marca = { inseriu: false };
  const out = await a.comEmpresa(empresaId, (tx) => fn(espiao(tx, marca)), opcoes);
  if (marca.inseriu) {
    throw new Error("queda depois do COMMIT");
  }
  return out;
};

/**
 * Um `Transacao` que, logo depois de uma consulta cujo texto contém `casa`, roda `depois` e espera
 * 300 ms: a janela entre a leitura e a gravação da mudança (MP-K5d, MP-K5e). Com a trava certa, o
 * painel fica preso até o COMMIT da mudança; sem ela, o painel grava dentro da janela.
 */
function comGancho(tx: Transacao, casa: string, depois: () => void): Transacao {
  return {
    query: async (texto: string, valores?: unknown[]) => {
      const r = await tx.query(texto, valores);
      if (texto.includes(casa)) {
        depois();
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      return r;
    },
  } as unknown as Transacao;
}

/**
 * Queda depois do COMMIT com a releitura atrasada (sonda S4): a primeira leitura da ação vê
 * `executando` mesmo com o COMMIT já feito. As outras leituras e as transações são reais.
 */
function comLeituraAtrasada(): ComEmpresa {
  let leituras = 0;
  return async <T>(
    empresaId: EmpresaId,
    fn: (tx: Transacao) => Promise<T>,
    opcoes?: OpcoesComEmpresa,
  ): Promise<T> => {
    if (opcoes?.atorId === undefined) {
      leituras += 1;
      if (leituras === 1) {
        return fn({
          query: <L extends Linha = Linha>() =>
            Promise.resolve({
              rows: [{ estado: "executando", resultado: null, alvo_id: null }] as unknown as L[],
              rowCount: 1,
              command: "SELECT",
              oid: 0,
              fields: [],
            }),
        });
      }
      return a.comEmpresa(empresaId, fn, opcoes);
    }
    const marca = { inseriu: false };
    const out = await a.comEmpresa(empresaId, (tx) => fn(espiao(tx, marca)), opcoes);
    if (marca.inseriu) {
      throw new Error("queda depois do COMMIT");
    }
    return out;
  };
}

/** Queda depois do COMMIT do estado final (qualquer resultado): a transação termina e só a resposta se perde. */
function comQuedaDepoisDoFinal(): ComEmpresa {
  return async <T>(
    empresaId: EmpresaId,
    fn: (tx: Transacao) => Promise<T>,
    opcoes?: OpcoesComEmpresa,
  ): Promise<T> => {
    if (opcoes?.atorId === undefined) {
      return a.comEmpresa(empresaId, fn, opcoes);
    }
    let finalizou = false;
    const out = await a.comEmpresa(
      empresaId,
      (tx) =>
        fn({
          query: <L extends Linha = Linha>(texto: string, valores?: readonly unknown[]) => {
            if (texto.includes("alvo_id = $7")) {
              finalizou = true;
            }
            return tx.query<L>(texto, valores);
          },
        }),
      opcoes,
    );
    if (finalizou) {
      throw new Error("queda depois do COMMIT");
    }
    return out;
  };
}

/** O estado final que falha no `UPDATE` da ação, depois do `INSERT` da mudança (tudo cai junto). */
const comFalhaNoEstadoFinal: ComEmpresa = async <T>(
  empresaId: EmpresaId,
  fn: (tx: Transacao) => Promise<T>,
  opcoes?: OpcoesComEmpresa,
): Promise<T> =>
  a.comEmpresa(empresaId, (tx) => fn(espiao(tx, { inseriu: false }, "alvo_id = $7")), opcoes);

/** O UPDATE do estado final não acha a linha: não lança, devolve 0 linhas. */
const comUpdateSemLinha: ComEmpresa = async <T>(
  empresaId: EmpresaId,
  fn: (tx: Transacao) => Promise<T>,
  opcoes?: OpcoesComEmpresa,
): Promise<T> =>
  a.comEmpresa(
    empresaId,
    (tx) =>
      fn({
        query: <L extends Linha = Linha>(texto: string, valores?: readonly unknown[]) =>
          texto.includes("alvo_id = $7")
            ? Promise.resolve({
                rows: [] as L[],
                rowCount: 0,
                command: "UPDATE",
                oid: 0,
                fields: [],
              })
            : tx.query<L>(texto, valores),
      }),
    opcoes,
  );

describe("MP-E: preparar e executar", () => {
  it("MP-E1 preparar não grava: ação aberta, resumo com o fecho, preço continua 5000, 0 mudanças", async () => {
    const m = await mundo();
    const p = await preparar(m, precoCorte(5000, 5500, m.c));
    expect(p.tipo).toBe("mudar_preco");
    expect(p.resumo).toBe(`${RESUMO} ${FECHO_DO_RESUMO}`);
    expect(await estadoDaAcao(m, p.acaoId)).toMatchObject({ estado: "aberta" });
    expect(await preco(m)).toBe(5000);
    expect(await contar(m, "mudancas_config")).toBe(0);
  });

  it("MP-E2 executar: confirmada, alvo é a mudança, texto de sucesso, preço 5500, 1 mudança sem o fecho, 1 aviso", async () => {
    const m = await mundo();
    const p = await preparar(m, precoCorte(5000, 5500, m.c));
    const r = await executar(m, p.acaoId);
    expect(r.ok).toBe(true);
    if (!r.ok) {
      throw new Error("executar recusado");
    }
    expect(r).toMatchObject({ estado: "confirmada", resultado: "ok" });
    expect(r.texto).toBe(textoDoSucesso("mudar_preco", ROTULO));
    expect(r.texto.startsWith("Pronto, mudança gravada")).toBe(true);
    expect(await preco(m)).toBe(5500);
    const mudancas = await consulta<{ id: string; resumo: string; acao_id: string }>(
      m,
      "SELECT id, resumo, acao_id FROM public.mudancas_config",
    );
    expect(mudancas).toHaveLength(1);
    expect(mudancas[0]).toMatchObject({ resumo: RESUMO, acao_id: p.acaoId });
    expect(r.alvoId).toBe(mudancas[0]?.id);
    expect(await contar(m, "avisos_email")).toBe(1);
  });

  it("MP-E3 cada um dos 7 tipos, preparado e executado: confirmada com o mesmo tipo", async () => {
    const m = await mundo();
    const c = m.c;
    const casos: EntradaMudanca[] = [
      precoCorte(5000, 5500, c),
      {
        tipo: "criar_servico",
        itens: [
          {
            alvo: "servico",
            id: randomUUID(),
            nome: "Sobrancelha",
            antes: null,
            depois: { nome: "Sobrancelha", duracaoMin: 10, precoCentavos: 1500, tipoPreco: "fixo" },
          },
        ],
        resumo: "Criar o serviço Sobrancelha.",
        rotulo: "Sobrancelha",
      },
      {
        tipo: "mudar_servico",
        itens: [
          {
            alvo: "servico",
            id: c.servico,
            nome: "Corte",
            antes: { nome: "Corte" },
            depois: { nome: "Corte masculino" },
          },
        ],
        resumo: "Renomear o Corte.",
        rotulo: "Corte",
      },
      {
        tipo: "mudar_horario",
        itens: [
          {
            alvo: "horario",
            dia: 6,
            antes: [
              { inicio: "09:00", fim: "12:00" },
              { inicio: "13:00", fim: "18:00" },
            ],
            depois: [{ inicio: "09:00", fim: "14:00" }],
          },
        ],
        resumo: "Sábado das 9h às 14h.",
        rotulo: "Sábado",
      },
      {
        tipo: "mudar_desconto",
        itens: [
          {
            alvo: "servico",
            id: c.servico,
            nome: "Corte",
            antes: { descontoMaximoPct: null },
            depois: { descontoMaximoPct: 10 },
          },
        ],
        resumo: "Desconto de 10 % no Corte.",
        rotulo: "Corte: 10 %",
      },
      {
        tipo: "mudar_informacao",
        itens: [
          {
            alvo: "secretaria",
            antes: { informacoesNegocio: null },
            depois: { informacoesNegocio: "Atendemos com hora marcada." },
          },
        ],
        resumo: "Informação do negócio.",
        rotulo: "Informações",
      },
      {
        tipo: "mudar_atendimento",
        itens: [
          {
            alvo: "secretaria",
            antes: { tom: "informal" },
            depois: { tom: "formal" },
          },
        ],
        resumo: "Tom formal.",
        rotulo: "Tom",
      },
    ];
    for (const entrada of casos) {
      const p = await preparar(m, entrada);
      const r = await executar(m, p.acaoId);
      expect(r).toMatchObject({ ok: true, estado: "confirmada", resultado: "ok" });
      const tipos = await consulta<{ tipo: string }>(
        m,
        "SELECT tipo FROM public.mudancas_config WHERE acao_id = $1",
        [p.acaoId],
      );
      expect(tipos).toEqual([{ tipo: entrada.tipo }]);
      expect(await estadoDaAcao(m, p.acaoId)).toMatchObject({ estado: "confirmada" });
    }
  });

  it("MP-E16 os quatro tipos da entrevista, preparados e executados: confirmada, o texto de sucesso de cada um e o efeito no banco", async () => {
    const m = await mundo();
    const c = m.c;
    await painel(
      m,
      "INSERT INTO public.secretaria_config (empresa_id) VALUES ($1) ON CONFLICT (empresa_id) DO NOTHING",
      [c.empresa],
    );
    await darNomeAtendente(a, c.empresa);
    const criarDois = await preparar(m, {
      tipo: "criar_servicos",
      itens: [
        {
          alvo: "servico",
          id: randomUUID(),
          nome: "Pé",
          antes: null,
          depois: { nome: "Pé", duracaoMin: 30, precoCentavos: 4000, tipoPreco: "fixo" },
        },
        {
          alvo: "servico",
          id: randomUUID(),
          nome: "Mão",
          antes: null,
          depois: { nome: "Mão", duracaoMin: 30, precoCentavos: 3500, tipoPreco: "fixo" },
        },
      ],
      resumo: "Criar Pé e Mão.",
      rotulo: "Pé e Mão",
    });
    const r1 = await executarOk(m, criarDois.acaoId);
    expect(r1).toMatchObject({ estado: "confirmada", resultado: "ok" });
    expect(r1.texto).toBe(textoDoSucesso("criar_servicos", "Pé e Mão"));
    expect(
      await consulta<{ nome: string }>(
        m,
        "SELECT nome FROM public.servicos WHERE nome IN ('Pé', 'Mão') ORDER BY nome",
      ),
    ).toEqual([{ nome: "Mão" }, { nome: "Pé" }]);

    const equipe = await preparar(m, {
      tipo: "mudar_equipe",
      itens: [
        {
          alvo: "profissional",
          id: randomUUID(),
          nome: "Renata",
          antes: null,
          depois: { nome: "Renata", servicos: [{ id: c.servico, nome: "Corte" }] },
        },
      ],
      resumo: "Incluir a Renata.",
      rotulo: "Renata",
    });
    const r2 = await executarOk(m, equipe.acaoId);
    expect(r2).toMatchObject({ estado: "confirmada", resultado: "ok" });
    expect(r2.texto).toBe(textoDoSucesso("mudar_equipe", "Renata"));
    expect(
      await consulta<{ nome: string }>(
        m,
        "SELECT p.nome FROM public.profissionais p JOIN public.profissionais_servicos ps ON ps.profissional_id = p.id WHERE p.nome = 'Renata' AND ps.servico_id = $1",
        [c.servico],
      ),
    ).toEqual([{ nome: "Renata" }]);

    const perguntas = await preparar(m, {
      tipo: "mudar_perguntas",
      itens: [
        {
          alvo: "servico_perguntas",
          id: c.servico,
          nome: "Corte",
          antes: [],
          depois: ["Qual o tamanho do cabelo?"],
        },
      ],
      resumo: "Uma pergunta no Corte.",
      rotulo: "Corte",
    });
    const r3 = await executarOk(m, perguntas.acaoId);
    expect(r3).toMatchObject({ estado: "confirmada", resultado: "ok" });
    expect(r3.texto).toBe(textoDoSucesso("mudar_perguntas", "Corte"));
    expect(
      await consulta<{ perguntas: string[] }>(
        m,
        "SELECT perguntas_orcamento AS perguntas FROM public.servicos WHERE id = $1",
        [c.servico],
      ),
    ).toEqual([{ perguntas: ["Qual o tamanho do cabelo?"] }]);

    const ligar = await preparar(m, {
      tipo: "ligar_secretaria",
      itens: [{ alvo: "secretaria", antes: { ligada: false }, depois: { ligada: true } }],
      resumo: "Ligar a secretária.",
      rotulo: "Ligar",
    });
    const r4 = await executarOk(m, ligar.acaoId);
    expect(r4).toMatchObject({ estado: "confirmada", resultado: "ok" });
    expect(r4.texto).toBe(textoDoSucesso("ligar_secretaria", "Ligar"));
    expect(
      await consulta<{ ligada: boolean }>(
        m,
        "SELECT ligada FROM public.secretaria_config WHERE empresa_id = $1",
        [c.empresa],
      ),
    ).toEqual([{ ligada: true }]);
    expect(await contar(m, "mudancas_config")).toBe(4);
  });

  it("MP-E8b nome de profissional repetido na execução (a equipe mudou no meio): falhou nome_repetido com o texto de profissional", async () => {
    const m = await mundo();
    const p = await preparar(m, {
      tipo: "mudar_equipe",
      itens: [
        {
          alvo: "profissional",
          id: randomUUID(),
          nome: "Renata",
          antes: null,
          depois: { nome: "Renata", servicos: [{ id: m.c.servico, nome: "Corte" }] },
        },
      ],
      resumo: "Incluir a Renata.",
      rotulo: "Renata",
    });
    await semearProfissional(a, m.c.empresa, { nome: "Renata" });
    const r = await executar(m, p.acaoId);
    expect(r).toMatchObject({ ok: true, estado: "falhou", resultado: "nome_repetido" });
    if (!r.ok) {
      throw new Error("executar recusado");
    }
    expect(r.texto).toBe(textoDaFalha("nome_repetido", "mudar_equipe"));
    expect(r.texto).toContain("já existe um profissional com esse nome");
    expect(await contar(m, "mudancas_config")).toBe(0);
  });

  it("MP-E4 entradas recusadas: dado_invalido (5) e vez_perdida (1), nenhuma ação criada", async () => {
    const m = await mundo();
    const base = precoCorte(5000, 5500, m.c);
    const recusas: Array<[string, EntradaMudanca]> = [
      ["tipo antigo", { ...base, tipo: "bloquear" } as unknown as EntradaMudanca],
      ["itens vazios", { ...base, itens: [] }],
      [
        "tipo que não combina",
        {
          ...base,
          tipo: "mudar_preco",
          itens: [
            { alvo: "horario", dia: 1, antes: [], depois: [{ inicio: "09:00", fim: "10:00" }] },
          ],
        },
      ],
      ["rótulo vazio", { ...base, rotulo: "" }],
      ["resumo vazio", { ...base, resumo: "" }],
    ];
    for (const [, entrada] of recusas) {
      expect(await m.c.m.acoes.prepararMudanca(m.ctx, entrada)).toEqual({
        ok: false,
        motivo: "dado_invalido",
      });
    }
    const semVez: VezDono = { ...m.ctx, turnoId: randomUUID() };
    expect(await m.c.m.acoes.prepararMudanca(semVez, base)).toEqual({
      ok: false,
      motivo: "vez_perdida",
    });
    expect(await contar(m, "acoes_dono")).toBe(0);
  });

  it("MP-E5 limites do resumo: 4.000 caracteres com o fecho passam; 4.001 não. Bytes: o maior que cabe em 12.000 passa; um emoji a mais não", async () => {
    const m = await mundo();
    const comResumo = (resumo: string) => ({ ...precoCorte(5000, 5500, m.c), resumo });
    expect((await m.c.m.acoes.prepararMudanca(m.ctx, comResumo("a".repeat(4000)))).ok).toBe(false);
    expect(
      (await m.c.m.acoes.prepararMudanca(m.ctx, comResumo("a".repeat(4000 - EXTRA_CARACTERES)))).ok,
    ).toBe(true);
    await limparTudo(a);
    const m2 = await mundo();
    expect(
      (
        await m2.c.m.acoes.prepararMudanca(m2.ctx, {
          ...precoCorte(5000, 5500, m2.c),
          resumo: "a".repeat(4001 - EXTRA_CARACTERES),
        })
      ).ok,
    ).toBe(false);
    // Bytes: a conta é com o fecho. O maior número de emojis que cabe em 12.000 bytes passa.
    const emojisMax = Math.floor((12_000 - EXTRA_BYTES) / 4);
    const emoji = "😀";
    const mm = await mundo();
    expect(
      (
        await mm.c.m.acoes.prepararMudanca(mm.ctx, {
          ...precoCorte(5000, 5500, mm.c),
          resumo: emoji.repeat(emojisMax),
        })
      ).ok,
    ).toBe(true);
    await limparTudo(a);
    const mm2 = await mundo();
    expect(
      (
        await mm2.c.m.acoes.prepararMudanca(mm2.ctx, {
          ...precoCorte(5000, 5500, mm2.c),
          resumo: emoji.repeat(emojisMax + 1),
        })
      ).ok,
    ).toBe(false);
  });

  it("MP-E6 dados grandes: mudar_informacao com antes de 4.000 aspas retas e depois de 4.000 aspas curvas, passa e executa", async () => {
    const m = await mundo();
    // 4.000 aspas dos dois lados; o depois usa a aspa curva porque 4.000 retas iguais não mudariam nada.
    const antes = '"'.repeat(4000);
    const depois = "\u201C".repeat(4000);
    await painel(
      m,
      "INSERT INTO public.secretaria_config (empresa_id, informacoes_negocio) VALUES ($1, $2)",
      [m.c.empresa, antes],
    );
    const p = await preparar(m, {
      tipo: "mudar_informacao",
      itens: [
        {
          alvo: "secretaria",
          antes: { informacoesNegocio: antes },
          depois: { informacoesNegocio: depois },
        },
      ],
      resumo: "Trocar as informações do negócio.",
      rotulo: "Informações",
    });
    const r = await executar(m, p.acaoId);
    expect(r).toMatchObject({ estado: "confirmada", resultado: "ok" });
    const gravado = await consulta<{ informacoes_negocio: string }>(
      m,
      "SELECT informacoes_negocio FROM public.secretaria_config WHERE empresa_id = $1",
      [m.c.empresa],
    );
    expect(gravado[0]?.informacoes_negocio).toBe(depois);
    // Tamanho real de `itens::text` da mudança (o limite do CHECK é 90.000 bytes).
    const medida = await consulta<{ bytes: number }>(
      m,
      "SELECT octet_length(itens::text) AS bytes FROM public.mudancas_config WHERE acao_id = $1",
      [p.acaoId],
    );
    expect(medida[0]?.bytes).toBeGreaterThan(0);
    expect(medida[0]?.bytes).toBeLessThanOrEqual(90_000);
  });

  it("MP-E7 o painel muda o preço entre o resumo e o sim: falhou ja_alterado, preço do painel mantido", async () => {
    const m = await mundo();
    const p = await preparar(m, precoCorte(5000, 5500, m.c));
    await painel(m, "UPDATE public.servicos SET preco_centavos = 6000 WHERE id = $1", [
      m.c.servico,
    ]);
    const r = await executar(m, p.acaoId);
    expect(r).toMatchObject({ ok: true, estado: "falhou", resultado: "ja_alterado", alvoId: null });
    if (!r.ok) {
      throw new Error("executar recusado");
    }
    expect(r.texto).toBe(textoDaFalha("ja_alterado"));
    expect(await preco(m)).toBe(6000);
    expect(await contar(m, "mudancas_config")).toBe(0);
    expect(await contar(m, "avisos_email")).toBe(0);
  });

  it("MP-E8 nome repetido na execução (o painel criou o serviço no meio): falhou nome_repetido", async () => {
    const m = await mundo();
    const p = await preparar(m, {
      tipo: "criar_servico",
      itens: [
        {
          alvo: "servico",
          id: randomUUID(),
          nome: "Sobrancelha",
          antes: null,
          depois: { nome: "Sobrancelha", duracaoMin: 10, precoCentavos: 1500, tipoPreco: "fixo" },
        },
      ],
      resumo: "Criar a Sobrancelha.",
      rotulo: "Sobrancelha",
    });
    await semearServico(a, m.c.empresa, { nome: "Sobrancelha" });
    const r = await executar(m, p.acaoId);
    expect(r).toMatchObject({ ok: true, estado: "falhou", resultado: "nome_repetido" });
    if (!r.ok) {
      throw new Error("executar recusado");
    }
    expect(r.texto).toContain("já existe um serviço com esse nome");
    expect(await contar(m, "mudancas_config")).toBe(0);
  });

  it("MP-E9 executar duas vezes: a segunda é nao_esta_aberta; 1 mudança, 1 aviso", async () => {
    const m = await mundo();
    const p = await preparar(m, precoCorte(5000, 5500, m.c));
    expect((await executar(m, p.acaoId)).ok).toBe(true);
    expect(await executar(m, p.acaoId)).toEqual({ ok: false, motivo: "nao_esta_aberta" });
    expect(await contar(m, "mudancas_config")).toBe(1);
    expect(await contar(m, "avisos_email")).toBe(1);
  });

  it("MP-E10 com 16 minutos: vencida, nada gravado; com 14: grava", async () => {
    const m = await mundo();
    const vencida = await preparar(m, precoCorte(5000, 5500, m.c));
    await envelhecerAcao(a, m.c.empresa, m.c.conta, vencida.acaoId, ACAO_VALIDADE_MINUTOS + 1);
    expect(await executar(m, vencida.acaoId)).toEqual({ ok: false, motivo: "vencida" });
    expect(await preco(m)).toBe(5000);
    expect(await contar(m, "mudancas_config")).toBe(0);
    const no_prazo = await preparar(m, precoCorte(5000, 5500, m.c));
    await envelhecerAcao(a, m.c.empresa, m.c.conta, no_prazo.acaoId, ACAO_VALIDADE_MINUTOS - 1);
    expect((await executar(m, no_prazo.acaoId)).ok).toBe(true);
    expect(await contar(m, "mudancas_config")).toBe(1);
  });

  it("MP-E11 queda antes do COMMIT: interrompida, preço 5000, 0 mudanças, 0 avisos", async () => {
    const m = await mundo();
    const p = await preparar(m, precoCorte(5000, 5500, m.c));
    const quebrado = criarModoDonoAcoes({ comEmpresa: comQuedaAntesDoCommit, cofre: obterCofre() });
    const r = await quebrado.executarAcao(m.ctx, p.acaoId);
    expect(r).toMatchObject({ ok: true, estado: "interrompida", texto: TEXTO_ACAO_INTERROMPIDA });
    expect(await preco(m)).toBe(5000);
    expect(await contar(m, "mudancas_config")).toBe(0);
    expect(await contar(m, "avisos_email")).toBe(0);
  });

  it("MP-E12 queda depois do COMMIT: confirmada (lida de volta), preço 5500, 1 mudança, 1 aviso", async () => {
    const m = await mundo();
    const p = await preparar(m, precoCorte(5000, 5500, m.c));
    const quebrado = criarModoDonoAcoes({
      comEmpresa: comQuedaDepoisDoCommit,
      cofre: obterCofre(),
    });
    const r = await quebrado.executarAcao(m.ctx, p.acaoId);
    expect(r).toMatchObject({
      ok: true,
      estado: "confirmada",
      resultado: "ok",
      texto: "Pronto, mudança gravada: Corte: R$ 55,00.",
    });
    expect(await preco(m)).toBe(5500);
    expect(await contar(m, "mudancas_config")).toBe(1);
    expect(await contar(m, "avisos_email")).toBe(1);
  });

  it("MP-E12b (D16) queda depois do COMMIT e releitura atrasada: a troca falha, relê e devolve confirmada", async () => {
    const m = await mundo();
    const p = await preparar(m, precoCorte(5000, 5500, m.c));
    const quebrado = criarModoDonoAcoes({ comEmpresa: comLeituraAtrasada(), cofre: obterCofre() });
    const r = await quebrado.executarAcao(m.ctx, p.acaoId);
    expect(r).toMatchObject({ ok: true, estado: "confirmada", resultado: "ok" });
    expect((await estadoDaAcao(m, p.acaoId))?.estado).toBe("confirmada");
    expect(await preco(m)).toBe(5500);
    expect(await contar(m, "mudancas_config")).toBe(1);
    expect(await contar(m, "avisos_email")).toBe(1);
  });

  it("MP-E12c (E2) queda depois do COMMIT de uma falha (ja_alterado): falhou ja_alterado, lido de volta", async () => {
    const m = await mundo();
    const p = await preparar(m, precoCorte(5000, 5500, m.c));
    await painel(m, "UPDATE public.servicos SET preco_centavos = 6000 WHERE id = $1", [
      m.c.servico,
    ]);
    const quebrado = criarModoDonoAcoes({
      comEmpresa: comQuedaDepoisDoFinal(),
      cofre: obterCofre(),
    });
    const r = await quebrado.executarAcao(m.ctx, p.acaoId);
    expect(r).toMatchObject({ ok: true, estado: "falhou", resultado: "ja_alterado" });
    expect((await estadoDaAcao(m, p.acaoId))?.estado).toBe("falhou");
    expect(await preco(m)).toBe(6000);
    expect(await contar(m, "mudancas_config")).toBe(0);
  });

  it("MP-E13 o UPDATE do estado final falha dentro da transação: tudo cai junto, ação interrompida", async () => {
    const m = await mundo();
    const p = await preparar(m, precoCorte(5000, 5500, m.c));
    const quebrado = criarModoDonoAcoes({ comEmpresa: comFalhaNoEstadoFinal, cofre: obterCofre() });
    const r = await quebrado.executarAcao(m.ctx, p.acaoId);
    expect(r).toMatchObject({ ok: true, estado: "interrompida" });
    expect(await preco(m)).toBe(5000);
    expect(await contar(m, "mudancas_config")).toBe(0);
    expect((await estadoDaAcao(m, p.acaoId))?.estado).toBe("interrompida");
  });

  it("MP-E17 o UPDATE do estado final acha 0 linhas (sem erro): a checagem derruba tudo, ação interrompida", async () => {
    const m = await mundo();
    const p = await preparar(m, precoCorte(5000, 5500, m.c));
    const quebrado = criarModoDonoAcoes({ comEmpresa: comUpdateSemLinha, cofre: obterCofre() });
    const r = await quebrado.executarAcao(m.ctx, p.acaoId);
    expect(r).toMatchObject({ ok: true, estado: "interrompida" });
    expect(await preco(m)).toBe(5000);
    expect(await contar(m, "mudancas_config")).toBe(0);
    expect((await estadoDaAcao(m, p.acaoId))?.estado).toBe("interrompida");
  });

  it("MP-E14 processo morto: ação deixada em executando e interromperAcao; nenhuma mudança com aquele acao_id", async () => {
    const m = await mundo();
    const p = await preparar(m, precoCorte(5000, 5500, m.c));
    await painel(m, "UPDATE public.acoes_dono SET estado = 'executando' WHERE id = $1", [p.acaoId]);
    expect(await m.c.m.acoes.interromperAcao(m.ctx, p.acaoId)).toBe(true);
    expect(await estadoDaAcao(m, p.acaoId)).toMatchObject({ estado: "interrompida" });
    expect(await preco(m)).toBe(5000);
    expect(
      await consulta(m, "SELECT 1 FROM public.mudancas_config WHERE acao_id = $1", [p.acaoId]),
    ).toEqual([]);
  });

  it("MP-E15 dados que não decifram (cifrados com a chave de outra empresa): falhou dado_invalido, nada gravado", async () => {
    const m = await mundo();
    const outra = await outraEmpresa();
    const p = await preparar(m, precoCorte(5000, 5500, m.c));
    await adulterarAcao(
      m,
      p.acaoId,
      "dados",
      cifradoDeTeste(outra, "acoes_dono.dados", '{"tipo":"mudar_preco"}'),
    );
    const r = await executar(m, p.acaoId);
    expect(r).toMatchObject({ ok: true, estado: "falhou", resultado: "dado_invalido" });
    expect(await preco(m)).toBe(5000);
    expect(await contar(m, "mudancas_config")).toBe(0);
  });

  it("MP-E15 resumo que não decifra: falhou dado_invalido, nada chamado", async () => {
    const m = await mundo();
    const outra = await outraEmpresa();
    const p = await preparar(m, precoCorte(5000, 5500, m.c));
    await adulterarAcao(m, p.acaoId, "resumo", cifradoDeTeste(outra, "acoes_dono.resumo", "outro"));
    const r = await executar(m, p.acaoId);
    expect(r).toMatchObject({ ok: true, estado: "falhou", resultado: "dado_invalido" });
    expect(await contar(m, "mudancas_config")).toBe(0);
  });
});

describe("MP-K: concorrência", () => {
  it("MP-K1 dois sim simultâneos: um confirmada, o outro nao_esta_aberta; 1 mudança, 1 aviso", async () => {
    const m = await mundo();
    const p = await preparar(m, precoCorte(5000, 5500, m.c));
    const [x, y] = await Promise.all([executar(m, p.acaoId), executar(m, p.acaoId)]);
    const estados = [x, y].map((r) => (r.ok ? r.estado : r.motivo)).sort();
    expect(estados).toEqual(["confirmada", "nao_esta_aberta"]);
    expect(await preco(m)).toBe(5500);
    expect(await contar(m, "mudancas_config")).toBe(1);
    expect(await contar(m, "avisos_email")).toBe(1);
  });

  it("MP-K2 dois desfazer simultâneos: um ok, o outro ja_desfeita; 2 linhas no histórico", async () => {
    const m = await mundo();
    const p = await preparar(m, precoCorte(5000, 5500, m.c));
    await executar(m, p.acaoId);
    const id =
      (await consulta<{ id: string }>(m, "SELECT id FROM public.mudancas_config"))[0]?.id ?? "";
    const mudancas = criarMudancasConfig({ comEmpresa: a.comEmpresa });
    const [x, y] = await Promise.all([
      mudancas.desfazer(m.c.empresa, m.c.conta, id),
      mudancas.desfazer(m.c.empresa, m.c.conta, id),
    ]);
    expect([x, y].filter((r) => r.ok)).toHaveLength(1);
    expect([x, y].map((r) => (r.ok ? "ok" : r.motivo)).sort()).toEqual(["ja_desfeita", "ok"]);
    expect(await contar(m, "mudancas_config")).toBe(2);
  });

  it("MP-K3 duas contas (dono e administrador), 5000 para 5500 e 5000 para 6000 juntas: uma confirmada, a outra ja_alterado", async () => {
    const m = await mundo();
    const admin = await semearConta(a, m.c.empresa, { papel: "admin_axiordos" });
    const ctxAdmin = await vezDono(m.c, await abrirConversaDono(m.c, { conta: admin }));
    const pDono = await preparar(m, precoCorte(5000, 5500, m.c));
    const pAdmin = preparoOk(
      await m.c.m.acoes.prepararMudanca(ctxAdmin, precoCorte(5000, 6000, m.c)),
    );
    const [x, y] = await Promise.all([
      executar(m, pDono.acaoId),
      executar(m, pAdmin.acaoId, ctxAdmin),
    ]);
    const resultados = [x, y].map((r) => (r.ok ? `${r.estado}:${r.resultado}` : r.motivo));
    expect(resultados.sort()).toEqual(["confirmada:ok", "falhou:ja_alterado"]);
    const vencedora = x.ok && x.estado === "confirmada" ? 5500 : 6000;
    expect(await preco(m)).toBe(vencedora);
    expect(await contar(m, "mudancas_config")).toBe(1);
  });

  it("MP-K4 mudança de horário e substituirHorarios do painel ao mesmo tempo, 10 rodadas: nenhum impasse", async () => {
    const m = await mundo();
    const sabado = (): Promise<Array<{ inicio: string; fim: string }>> =>
      consulta<{ inicio: string; fim: string }>(
        m,
        `SELECT to_char(inicio, 'HH24:MI') AS inicio, to_char(fim, 'HH24:MI') AS fim
           FROM public.horarios_funcionamento WHERE dia_semana = 6 ORDER BY inicio`,
      );
    // Cada rodada muda o sábado do painel (senão `substituirHorarios` devolve false, sem mudança).
    const semanaDoPainel = (rodada: number) =>
      Object.fromEntries(
        ([0, 1, 2, 3, 4, 5, 6] as const).map((d) => [
          d,
          d === 6
            ? [{ inicio: "09:00", fim: rodada % 2 === 0 ? "13:00" : "14:30" }]
            : [{ inicio: "09:00", fim: "18:00" }],
        ]),
      );
    for (let rodada = 0; rodada < 10; rodada += 1) {
      const antes = await sabado();
      const depois =
        rodada % 2 === 0
          ? [{ inicio: "09:00", fim: "10:00" }]
          : [{ inicio: "09:00", fim: "11:00" }];
      const p = await preparar(m, {
        tipo: "mudar_horario",
        itens: [{ alvo: "horario", dia: 6, antes, depois }] as ItemMudanca[],
        resumo: "Sábado.",
        rotulo: "Sábado",
      });
      const [r, painelOk] = await Promise.all([
        executar(m, p.acaoId),
        substituirHorarios(m.c.empresa, m.c.conta, semanaDoPainel(rodada)),
      ]);
      expect(painelOk).toBe(true);
      expect(r.ok).toBe(true);
      if (!r.ok) {
        throw new Error("executar recusado");
      }
      expect(["confirmada", "falhou"]).toContain(r.estado);
      if (r.estado === "falhou") {
        expect(r.resultado).toBe("ja_alterado");
      }
      // Estado final no banco: se a mudança perdeu, o sábado é o do painel; se ganhou, é o da
      // mudança ou o do painel (quem gravou por último). Nunca outra coisa.
      const doPainel = [{ inicio: "09:00", fim: rodada % 2 === 0 ? "13:00" : "14:30" }];
      const final = await sabado();
      if (r.estado === "falhou") {
        expect(final).toEqual(doPainel);
      } else {
        expect([doPainel, depois]).toContainEqual(final);
      }
    }
  });

  it("MP-K5 sem impasse com o painel: o painel segura o serviço e a mudança espera; ja_alterado, sem 40P01; e nome_repetido", async () => {
    const m = await mundo();
    const p = await preparar(m, precoCorte(5000, 5500, m.c));
    const painelTx = await abrirTransacaoApp(m.c.empresa, m.c.conta);
    await painelTx.query("UPDATE public.servicos SET preco_centavos = 6000 WHERE id = $1", [
      m.c.servico,
    ]);
    const pidPainel = await pidDe(painelTx);
    const execucao = executar(m, p.acaoId);
    await esperarBloqueioPor(a.dono, pidPainel);
    await painelTx.query("COMMIT");
    const r = await execucao;
    expect(r).toMatchObject({ ok: true, estado: "falhou", resultado: "ja_alterado" });
    await painelTx.end();

    const m2 = await mundo();
    const nome = await preparar(m2, {
      tipo: "criar_servico",
      itens: [
        {
          alvo: "servico",
          id: randomUUID(),
          nome: "Sobrancelha",
          antes: null,
          depois: { nome: "Sobrancelha", duracaoMin: 10, precoCentavos: 1500, tipoPreco: "fixo" },
        },
      ],
      resumo: "Criar a Sobrancelha.",
      rotulo: "Sobrancelha",
    });
    const painel2 = await abrirTransacaoApp(m2.c.empresa, m2.c.conta);
    await painel2.query(
      `INSERT INTO public.servicos (empresa_id, nome, duracao_min, preco_centavos) VALUES ($1, 'Sobrancelha', 30, 2000)`,
      [m2.c.empresa],
    );
    const pid2 = await pidDe(painel2);
    const execucao2 = executar(m2, nome.acaoId);
    await esperarBloqueioPor(a.dono, pid2);
    await painel2.query("COMMIT");
    const r2 = await execucao2;
    expect(r2).toMatchObject({ ok: true, estado: "falhou", resultado: "nome_repetido" });
    await painel2.end();
  });

  /**
   * Um `aplicar` aberto (com a transação segurando as travas até `gate`) e, na outra conexão, um
   * `FOR SHARE` na empresa (o que a agenda faz) e um INSERT em `auditoria` (FK para `empresas`).
   * Devolve se o `FOR SHARE` voltou em 300 ms e se o INSERT esperou 2 s.
   */
  async function aplicarEOutraConexao(
    m: Mundo,
    tipo: TipoMudanca,
    acaoId: string,
    itens: ItemMudanca[],
  ): Promise<{ readonly sharePassou: boolean; readonly auditoriaEsperou: boolean }> {
    // O "sim" dado: a ação vai a `executando` (D17 exige).
    await painel(m, "UPDATE public.acoes_dono SET estado = 'executando' WHERE id = $1", [acaoId]);
    const mudancas = criarMudancasConfig({ comEmpresa: a.comEmpresa });
    const gate = adiado();
    const segurando = comCanalDeAuditoria("modo_dono", () =>
      a.comEmpresa(
        m.c.empresa,
        async (tx) => {
          await mudancas.aplicar(tx, {
            empresaId: m.c.empresa,
            contaId: m.c.conta,
            acaoId,
            tipo,
            itens,
            resumo: RESUMO,
          });
          await gate.promessa;
        },
        { atorId: m.c.conta },
      ),
    );
    await new Promise((r) => setTimeout(r, 200));
    const leitor = await abrirTransacaoApp(m.c.empresa, m.c.conta);
    let sharePassou = false;
    const esperando = leitor
      .query("SELECT 1 FROM public.empresas WHERE id = $1 FOR SHARE", [m.c.empresa])
      .then(() => {
        sharePassou = true;
      });
    await new Promise((r) => setTimeout(r, 300));
    const sharePassouAntes = sharePassou;
    let auditoriaEsperou = false;
    const auditoria = comoDonoAtor(a.dono, m.c.empresa, m.c.conta, (q) =>
      q.query(
        "INSERT INTO public.auditoria (empresa_id, ator_id, tabela, acao) VALUES ($1, $2, 'teste', 'inserir')",
        [m.c.empresa, m.c.conta],
      ),
    );
    await Promise.race([
      auditoria,
      new Promise((_, rejeita) =>
        setTimeout(() => {
          auditoriaEsperou = true;
          rejeita(new Error("auditoria esperou"));
        }, 2000),
      ),
    ]).catch(() => undefined);
    gate.liberar();
    await segurando;
    await esperando;
    await leitor.query("COMMIT");
    await leitor.end();
    return { sharePassou: sharePassouAntes, auditoriaEsperou };
  }

  it("MP-K6a (D14) mudança de horário aberta segura FOR SHARE da empresa; a auditoria não espera", async () => {
    const m = await mundo();
    const dia = 6;
    const atual = await consulta<{ inicio: string; fim: string }>(
      m,
      `SELECT to_char(inicio, 'HH24:MI') AS inicio, to_char(fim, 'HH24:MI') AS fim
         FROM public.horarios_funcionamento WHERE dia_semana = $1 ORDER BY inicio`,
      [dia],
    );
    const depois = [{ inicio: "08:00", fim: "12:00" }];
    const itens: ItemMudanca[] = [
      { alvo: "horario", dia: dia as 6, antes: atual, depois } as ItemMudanca,
    ];
    const p = await preparar(m, {
      tipo: "mudar_horario",
      itens,
      resumo: "Sábado",
      rotulo: "Sábado",
    });
    const r = await aplicarEOutraConexao(m, "mudar_horario", p.acaoId, itens);
    expect(r).toEqual({ sharePassou: false, auditoriaEsperou: false });
  });

  it("MP-K6b (D14) mudança de preço aberta não segura a empresa: o FOR SHARE passa; a auditoria não espera", async () => {
    const m = await mundo();
    const p = await preparar(m, precoCorte(5000, 5500, m.c));
    const itens = precoCorte(5000, 5500, m.c).itens as ItemMudanca[];
    const r = await aplicarEOutraConexao(m, "mudar_preco", p.acaoId, itens);
    expect(r).toEqual({ sharePassou: true, auditoriaEsperou: false });
  });

  it("MP-K6c (sugestão 2) mudança de preço aberta trava a linha do serviço sem bloquear a FK: um vínculo novo do mesmo serviço não espera", async () => {
    const m = await mundo();
    const outro = await semearProfissional(a, m.c.empresa, { nome: "Profissional de teste K6c" });
    const p = await preparar(m, precoCorte(5000, 5500, m.c));
    await painel(m, "UPDATE public.acoes_dono SET estado = 'executando' WHERE id = $1", [p.acaoId]);
    const mudancas = criarMudancasConfig({ comEmpresa: a.comEmpresa });
    const gate = adiado();
    const aplicou = adiado();
    const segurando = comCanalDeAuditoria("modo_dono", () =>
      a.comEmpresa(
        m.c.empresa,
        async (tx) => {
          await mudancas.aplicar(tx, {
            empresaId: m.c.empresa,
            contaId: m.c.conta,
            acaoId: p.acaoId,
            tipo: "mudar_preco",
            itens: precoCorte(5000, 5500, m.c).itens as ItemMudanca[],
            resumo: RESUMO,
          });
          // Sinal (sugestão 4): `aplicar` voltou, a linha do serviço já está travada pela transação.
          aplicou.liberar();
          await gate.promessa;
        },
        { atorId: m.c.conta },
      ),
    );
    await Promise.race([aplicou.promessa, segurando]);
    let vinculoEsperou = false;
    const vinculo = comoDonoAtor(a.dono, m.c.empresa, m.c.conta, (q) =>
      q.query(
        "INSERT INTO public.profissionais_servicos (empresa_id, profissional_id, servico_id) VALUES ($1, $2, $3)",
        [m.c.empresa, outro, m.c.servico],
      ),
    );
    await Promise.race([
      vinculo,
      new Promise((_, rejeita) =>
        setTimeout(() => {
          vinculoEsperou = true;
          rejeita(new Error("vínculo esperou"));
        }, 2000),
      ),
    ]).catch(() => undefined);
    gate.liberar();
    await segurando;
    await vinculo;
    expect(vinculoEsperou).toBe(false);
    expect(await preco(m)).toBe(5500);
  });

  it("MP-K7 serviço novo com equipe enquanto o painel segura o profissional: espera e termina ok depois do COMMIT", async () => {
    const m = await mundo();
    const novo = randomUUID();
    const p = await preparar(m, {
      tipo: "criar_servico",
      itens: [
        {
          alvo: "servico",
          id: novo,
          nome: "Sobrancelha",
          antes: null,
          depois: { nome: "Sobrancelha", duracaoMin: 10, precoCentavos: 1500, tipoPreco: "fixo" },
        },
        {
          alvo: "servico_equipe",
          id: novo,
          nome: "Sobrancelha",
          antes: [],
          depois: [m.c.profissional],
          nomes: ["Ju"],
        },
      ],
      resumo: "Criar a Sobrancelha com a Ju.",
      rotulo: "Sobrancelha",
    });
    const painelTx = await abrirTransacaoApp(m.c.empresa, m.c.conta);
    await painelTx.query("SELECT 1 FROM public.profissionais WHERE id = $1 FOR UPDATE", [
      m.c.profissional,
    ]);
    const pid = await pidDe(painelTx);
    const execucao = executar(m, p.acaoId);
    await esperarBloqueioPor(a.dono, pid);
    await painelTx.query("COMMIT");
    const r = await execucao;
    expect(r).toMatchObject({ ok: true, estado: "confirmada", resultado: "ok" });
    await painelTx.end();
  });

  it("MP-K5d (C3, R4 sozinho) o painel grava as regras entre a leitura e a gravação da mudança: o gravado pelo painel, por último, fica", async () => {
    const m = await mundo();
    const itens = [
      { alvo: "regras", antes: { descontoMaximoPct: 10 }, depois: { descontoMaximoPct: 15 } },
    ] as ItemMudanca[];
    const p = await preparar(m, {
      tipo: "mudar_desconto",
      itens,
      resumo: "Desconto da empresa.",
      rotulo: "Desconto",
    });
    await painel(m, "UPDATE public.acoes_dono SET estado = 'executando' WHERE id = $1", [p.acaoId]);
    const mudancas = criarMudancasConfig({ comEmpresa: a.comEmpresa });
    const depoisDaLeitura: Promise<void>[] = [];
    const r = await comCanalDeAuditoria("modo_dono", () =>
      a.comEmpresa(
        m.c.empresa,
        (tx) =>
          mudancas.aplicar(
            comGancho(tx, "FROM public.regras_orcamento", () => {
              depoisDaLeitura.push(
                painel(
                  m,
                  "UPDATE public.regras_orcamento SET desconto_maximo_pct = 20 WHERE empresa_id = $1",
                  [m.c.empresa],
                ),
              );
            }),
            {
              empresaId: m.c.empresa,
              contaId: m.c.conta,
              acaoId: p.acaoId,
              tipo: "mudar_desconto",
              itens,
              resumo: "Desconto da empresa.",
            },
          ),
        { atorId: m.c.conta },
      ),
    );
    await Promise.all(depoisDaLeitura);
    expect(r).toMatchObject({ ok: true });
    expect(
      await consulta(
        m,
        "SELECT desconto_maximo_pct FROM public.regras_orcamento WHERE empresa_id = $1",
        [m.c.empresa],
      ),
    ).toEqual([{ desconto_maximo_pct: 20 }]);
  });

  it("MP-K5e (C3, R5 sozinho) o painel grava a secretária entre a leitura e a gravação da mudança: o gravado pelo painel, por último, fica", async () => {
    const m = await mundo();
    await painel(
      m,
      "INSERT INTO public.secretaria_config (empresa_id) VALUES ($1) ON CONFLICT (empresa_id) DO NOTHING",
      [m.c.empresa],
    );
    await painel(m, "UPDATE public.secretaria_config SET tom = 'informal' WHERE empresa_id = $1", [
      m.c.empresa,
    ]);
    const itens = [
      { alvo: "secretaria", antes: { tom: "informal" }, depois: { tom: "formal" } },
    ] as ItemMudanca[];
    const p = await preparar(m, {
      tipo: "mudar_atendimento",
      itens,
      resumo: "Tom formal.",
      rotulo: "Tom",
    });
    await painel(m, "UPDATE public.acoes_dono SET estado = 'executando' WHERE id = $1", [p.acaoId]);
    const mudancas = criarMudancasConfig({ comEmpresa: a.comEmpresa });
    const depoisDaLeitura: Promise<void>[] = [];
    const r = await comCanalDeAuditoria("modo_dono", () =>
      a.comEmpresa(
        m.c.empresa,
        (tx) =>
          mudancas.aplicar(
            comGancho(tx, "FROM public.secretaria_config", () => {
              depoisDaLeitura.push(
                painel(
                  m,
                  "UPDATE public.secretaria_config SET tom = 'informal' WHERE empresa_id = $1",
                  [m.c.empresa],
                ),
              );
            }),
            {
              empresaId: m.c.empresa,
              contaId: m.c.conta,
              acaoId: p.acaoId,
              tipo: "mudar_atendimento",
              itens,
              resumo: "Tom formal.",
            },
          ),
        { atorId: m.c.conta },
      ),
    );
    await Promise.all(depoisDaLeitura);
    expect(r).toMatchObject({ ok: true });
    expect(
      await consulta(m, "SELECT tom FROM public.secretaria_config WHERE empresa_id = $1", [
        m.c.empresa,
      ]),
    ).toEqual([{ tom: "informal" }]);
  });

  it("MP-K5e (T2) o painel grava o endereço entre a leitura e a gravação da mudança: o gravado pelo painel, por último, fica", async () => {
    const m = await mundo();
    await painel(m, "UPDATE public.empresas SET endereco = 'Rua A, 1' WHERE id = $1", [
      m.c.empresa,
    ]);
    const itens = [
      { alvo: "empresa", antes: { endereco: "Rua A, 1" }, depois: { endereco: "Rua msg, 9" } },
    ] as ItemMudanca[];
    const p = await preparar(m, {
      tipo: "mudar_atendimento",
      itens,
      resumo: "Endereço",
      rotulo: "Endereço",
    });
    await painel(m, "UPDATE public.acoes_dono SET estado = 'executando' WHERE id = $1", [p.acaoId]);
    const mudancas = criarMudancasConfig({ comEmpresa: a.comEmpresa });
    const depoisDaLeitura: Promise<void>[] = [];
    const r = await comCanalDeAuditoria("modo_dono", () =>
      a.comEmpresa(
        m.c.empresa,
        (tx) =>
          mudancas.aplicar(
            comGancho(tx, "SELECT endereco FROM public.empresas", () => {
              depoisDaLeitura.push(
                painel(m, "UPDATE public.empresas SET endereco = 'Rua painel, 1' WHERE id = $1", [
                  m.c.empresa,
                ]),
              );
            }),
            {
              empresaId: m.c.empresa,
              contaId: m.c.conta,
              acaoId: p.acaoId,
              tipo: "mudar_atendimento",
              itens,
              resumo: "Endereço",
            },
          ),
        { atorId: m.c.conta },
      ),
    );
    await Promise.all(depoisDaLeitura);
    expect(r).toMatchObject({ ok: true });
    expect(
      await consulta(m, "SELECT endereco FROM public.empresas WHERE id = $1", [m.c.empresa]),
    ).toEqual([{ endereco: "Rua painel, 1" }]);
  });

  it("MP-T1 (D14, trava 1) a mudança espera a fila da empresa (trava 7306): quem a segura bloqueia o aplicar", async () => {
    const m = await mundo();
    const p = await preparar(m, precoCorte(5000, 5500, m.c));
    const segura = await abrirTransacaoApp(m.c.empresa, m.c.conta);
    await segura.query("SELECT pg_advisory_xact_lock(7306, hashtext($1::text))", [
      `mudancas:${m.c.empresa}`,
    ]);
    const pid = await pidDe(segura);
    const execucao = executar(m, p.acaoId);
    await esperarBloqueioPor(a.dono, pid);
    await segura.query("COMMIT");
    await segura.end();
    const r = await execucao;
    expect(r).toMatchObject({ ok: true, estado: "confirmada" });
  });

  it("MP-K8 (D14, T1) carga: salvar empresa (duas vezes), horários, serviço, regras do serviço e regras do painel, com aplicar e desfazer juntos; cada rodada lê o valor atual antes de preparar; nenhum 40P01, e um preço gravado e desfeito", async () => {
    // Ambiente próprio com 16 conexões (T1): é com a concorrência alta que o impasse do esquema
    // antigo aparece. Dentro de 20 s o laço roda o que couber; o caso inteiro fica abaixo de 90 s.
    const b = await abrirAmbiente(16);
    try {
      const c = await cenaDono(b);
      const m: Mundo = { c, ctx: await vezDono(c, await abrirConversaDono(c)) };
      const mudancas = criarMudancasConfig({ comEmpresa: b.comEmpresa });
      const painelOrc = criarOrcamentosPainel({
        comEmpresa: b.comEmpresa,
        cofre: obterCofre(),
        armazenamento: null,
      });
      const sabado = () =>
        consulta<{ inicio: string; fim: string }>(
          m,
          `SELECT to_char(inicio, 'HH24:MI') AS inicio, to_char(fim, 'HH24:MI') AS fim
             FROM public.horarios_funcionamento WHERE dia_semana = 6 ORDER BY inicio`,
        );
      const fimLaco = Date.now() + 20_000;
      let rodadas = 0;
      let precoGravado = 0;
      let precoDesfeito = 0;
      const erros: string[] = [];
      let anterior: { readonly id: string; readonly preco: boolean } | null = null;
      while (Date.now() < fimLaco && rodadas < 1000) {
        rodadas += 1;
        const par = rodadas % 2 === 0;
        // T1: o `antes` é o que está no banco agora (o painel mexe no preço e no sábado a cada
        // rodada, e a mensagem chega com o valor que já mudou).
        const precoAtual = await preco(m);
        const novoPreco = precoAtual === 5500 ? 5000 : 5500;
        const sabadoAtual = await sabado();
        const fimSabado = sabadoAtual[0]?.fim === "12:00" ? "13:00" : "12:00";
        const p = await preparar(
          m,
          par
            ? {
                tipo: "mudar_horario",
                itens: [
                  {
                    alvo: "horario",
                    dia: 6,
                    antes: sabadoAtual,
                    depois: [{ inicio: "09:00", fim: fimSabado }],
                  } as ItemMudanca,
                ],
                resumo: "Sábado",
                rotulo: "Sábado",
              }
            : precoCorte(precoAtual, novoPreco, m.c),
        );
        // O painel muda de verdade, a cada rodada, a descrição e o desconto máximo do serviço: são
        // campos que a mensagem de preço não compara. Só UPDATE que muda valor gera linha de
        // auditoria, e é a auditoria que leva o painel à linha da empresa (FK). Gravar o mesmo valor
        // não forma o impasse (docs/fatos-da-base.md, MP-K8). A mudança diverge do painel quando o
        // painel grava por último, e isso é o certo.
        const semana = {
          0: [{ inicio: "09:00", fim: "18:00" }],
          1: [{ inicio: "09:00", fim: "18:00" }],
          2: [{ inicio: "09:00", fim: "18:00" }],
          3: [{ inicio: "09:00", fim: "18:00" }],
          4: [{ inicio: "09:00", fim: "18:00" }],
          5: [{ inicio: "09:00", fim: "18:00" }],
          6: [{ inicio: "09:00", fim: sabadoAtual[0]?.fim ?? "12:00" }],
        };
        const resultados = await Promise.allSettled([
          executar(m, p.acaoId),
          anterior === null
            ? Promise.resolve(null)
            : mudancas.desfazer(m.c.empresa, m.c.conta, anterior.id),
          salvarEmpresa(m.c.empresa, m.c.conta, {
            nome: "Salão de teste",
            endereco: par ? "Rua A, 1" : "Rua B, 2",
            fusoHorario: "America/Sao_Paulo",
          }),
          salvarEmpresa(m.c.empresa, m.c.conta, {
            nome: "Salão de teste",
            endereco: par ? "Rua B, 2" : "Rua A, 1",
            fusoHorario: "America/Sao_Paulo",
          }),
          substituirHorarios(m.c.empresa, m.c.conta, semana),
          alterarServico(m.c.empresa, m.c.conta, m.c.servico, {
            nome: "Corte",
            descricao: `d${rodadas}`,
            duracaoMin: 30,
            precoCentavos: precoAtual,
          }),
          painelOrc.salvarRegrasDoServico(m.c.empresa, m.c.conta, m.c.servico, {
            tipoPreco: "fixo",
            descontoMaximoPct: rodadas % 20,
            perguntas: [],
          }),
          painelOrc.salvarRegras(m.c.empresa, m.c.conta, {
            descontoMaximoPct: rodadas % 3,
            limiteDonoCentavos: null,
            validadeDias: 7,
          }),
        ]);
        for (const r of resultados) {
          if (r.status === "rejected") {
            erros.push(String((r.reason as { code?: unknown } | null)?.code ?? "sem_codigo"));
          }
        }
        const desfeita = resultados[1];
        if (anterior?.preco && desfeita?.status === "fulfilled" && desfeita.value?.ok) {
          precoDesfeito += 1;
        }
        const exec = resultados[0] as
          | PromiseSettledResult<{ ok: boolean; estado?: string; alvoId?: string | null }>
          | undefined;
        if (
          exec?.status === "fulfilled" &&
          exec.value.ok &&
          exec.value.estado === "confirmada" &&
          exec.value.alvoId
        ) {
          anterior = { id: exec.value.alvoId, preco: !par };
          if (!par) {
            precoGravado += 1;
          }
        } else {
          anterior = null;
        }
      }
      expect(erros.filter((codigo) => codigo === "40P01")).toEqual([]);
      expect(erros).toEqual([]);
      expect(rodadas).toBeGreaterThanOrEqual(10);
      // O caso só prova o impasse se houve preço gravado e preço desfeito (não só horário).
      expect(precoGravado).toBeGreaterThan(0);
      expect(precoDesfeito).toBeGreaterThan(0);
    } finally {
      await fecharAmbiente(b);
    }
  }, 90_000);

  it("MP-K10 (D14, T1) carga por tipo: mudar_equipe e mudar_perguntas, cada uma aplicada e desfeita, com o painel mexendo em profissionais, serviços, regras, empresa e agenda; 16 conexões, 20 s; nenhum 40P01", async () => {
    // Ambiente próprio com 16 conexões, como MP-K8. Dentro de 20 s o laço roda o que couber.
    const b = await abrirAmbiente(16);
    try {
      const c = await cenaDono(b);
      const m: Mundo = { c, ctx: await vezDono(c, await abrirConversaDono(c)) };
      const mudancas = criarMudancasConfig({ comEmpresa: b.comEmpresa });
      const painelOrc = criarOrcamentosPainel({
        comEmpresa: b.comEmpresa,
        cofre: obterCofre(),
        armazenamento: null,
      });
      const barba = await semearServico(b, c.empresa, { nome: "Barba" });
      const lia = await semearProfissional(b, c.empresa, { nome: "Lia", servicos: [c.servico] });
      const teo = await semearProfissional(b, c.empresa, { nome: "Teo", servicos: [c.servico] });
      const corte = { id: c.servico, nome: "Corte" };
      const barbaRef = { id: barba, nome: "Barba" };
      const vinculosDe = (profissional: string) =>
        consulta<{ id: string; nome: string }>(
          m,
          `SELECT s.id, s.nome FROM public.profissionais_servicos ps
             JOIN public.servicos s ON s.id = ps.servico_id
            WHERE ps.profissional_id = $1 ORDER BY lower(s.nome), s.id`,
          [profissional],
        );
      const perguntasDe = async (): Promise<string[]> =>
        (
          await consulta<{ perguntas: string[] }>(
            m,
            "SELECT perguntas_orcamento AS perguntas FROM public.servicos WHERE id = $1",
            [c.servico],
          )
        )[0]?.perguntas ?? [];
      // Um dia útil novo a cada rodada, às 10h (o sábado da cena tem horário curto).
      const diaUtil = (k: number): string => {
        let d = new Date(`${diaDeHoje(3)}T12:00:00Z`);
        let uteis = -1;
        for (;;) {
          const dia = d.getUTCDay();
          if (dia >= 1 && dia <= 5) {
            uteis += 1;
            if (uteis === k) {
              return d.toISOString().slice(0, 10);
            }
          }
          d = new Date(d.getTime() + 86_400_000);
        }
      };
      const fimLaco = Date.now() + 20_000;
      let rodadas = 0;
      const aplicadas = { mudar_equipe: 0, mudar_perguntas: 0 };
      const desfeitas = { mudar_equipe: 0, mudar_perguntas: 0 };
      const erros: string[] = [];
      let anterior: {
        readonly id: string;
        readonly tipo: "mudar_equipe" | "mudar_perguntas";
      } | null = null;
      while (Date.now() < fimLaco && rodadas < 1000) {
        rodadas += 1;
        const par = rodadas % 2 === 0;
        const tipo = par ? "mudar_equipe" : "mudar_perguntas";
        // T1: o `antes` é o que está no banco agora (a rodada anterior pode ter mexido nele).
        let entrada: EntradaMudanca;
        if (tipo === "mudar_equipe") {
          const antes = await vinculosDe(lia);
          const depois = antes.length === 1 ? [corte, barbaRef] : [corte];
          entrada = {
            tipo,
            itens: [
              {
                alvo: "profissional",
                id: lia,
                nome: "Lia",
                antes: { servicos: antes },
                depois: { servicos: depois },
              },
            ],
            resumo: "Equipe da Lia",
            rotulo: "Lia",
          };
        } else {
          const antes = await perguntasDe();
          const depois = antes.length === 0 ? ["Qual o tamanho do cabelo?"] : [];
          entrada = {
            tipo,
            itens: [{ alvo: "servico_perguntas", id: c.servico, nome: "Corte", antes, depois }],
            resumo: "Perguntas do Corte",
            rotulo: "Corte",
          };
        }
        const p = await preparar(m, entrada);
        // O painel grava as perguntas que leu agora (como o resto da rodada): não apaga a mudança.
        const perguntasDoPainel = await perguntasDe();
        // Agenda: marca um atendimento num horário novo e cancela, na mesma rodada.
        const inicio = sp(diaUtil(rodadas), "10:00");
        const fim = new Date(inicio.getTime() + 30 * 60_000);
        const agenda = async () => {
          const agendamento = await inserirAgendamento(b, {
            empresa: c.empresa,
            profissional: teo,
            servico: c.servico,
            inicio,
            fim,
          });
          return cancelar(c.empresa, c.conta, agendamento, "Carga");
        };
        const resultados = await Promise.allSettled([
          executar(m, p.acaoId),
          anterior === null
            ? Promise.resolve(null)
            : mudancas.desfazer(c.empresa, c.conta, anterior.id),
          editarProfissionalComServicos(c.empresa, c.conta, teo, {
            nome: "Teo",
            servicoIds: par ? [c.servico] : [c.servico, barba],
          }),
          salvarEmpresa(c.empresa, c.conta, {
            nome: "Salão de teste",
            endereco: par ? "Rua A, 1" : "Rua B, 2",
            fusoHorario: "America/Sao_Paulo",
          }),
          alterarServico(c.empresa, c.conta, c.servico, {
            nome: "Corte",
            descricao: `d${rodadas}`,
            duracaoMin: 30,
            precoCentavos: 5000,
          }),
          painelOrc.salvarRegrasDoServico(c.empresa, c.conta, c.servico, {
            tipoPreco: "fixo",
            descontoMaximoPct: rodadas % 20,
            perguntas: perguntasDoPainel,
          }),
          agenda(),
        ]);
        for (const r of resultados) {
          if (r.status === "rejected") {
            erros.push(String((r.reason as { code?: unknown } | null)?.code ?? "sem_codigo"));
          }
        }
        const desfeita = resultados[1];
        if (anterior !== null && desfeita?.status === "fulfilled" && desfeita.value?.ok) {
          desfeitas[anterior.tipo] += 1;
        }
        const exec = resultados[0] as
          | PromiseSettledResult<{ ok: boolean; estado?: string; alvoId?: string | null }>
          | undefined;
        if (
          exec?.status === "fulfilled" &&
          exec.value.ok &&
          exec.value.estado === "confirmada" &&
          exec.value.alvoId
        ) {
          aplicadas[tipo] += 1;
          anterior = { id: exec.value.alvoId, tipo };
        } else {
          anterior = null;
        }
      }
      expect(erros.filter((codigo) => codigo === "40P01")).toEqual([]);
      expect(erros).toEqual([]);
      expect(rodadas).toBeGreaterThanOrEqual(10);
      expect(aplicadas.mudar_equipe).toBeGreaterThan(0);
      expect(aplicadas.mudar_perguntas).toBeGreaterThan(0);
      expect(desfeitas.mudar_equipe).toBeGreaterThan(0);
      expect(desfeitas.mudar_perguntas).toBeGreaterThan(0);
    } finally {
      await fecharAmbiente(b);
    }
  }, 90_000);

  // Carga, não prova da trava de profissionais: tirar essa trava (src/db/mudancas-config.ts) não faz
  // este teste falhar. Quem protege a trava é o EM-L1 (test/entrevista-mudancas.test.ts), que falha.
  it("MP-K10b (revisão 1, C11) mudar_equipe nas 3 pessoas que o painel edita: sem 40P01 e sem erro; a mudança e o painel têm sucesso", async () => {
    const b = await abrirAmbiente(16);
    try {
      const c = await cenaDono(b);
      const m: Mundo = { c, ctx: await vezDono(c, await abrirConversaDono(c)) };
      const nomes = ["Lia", "Teo", "Rita"] as const;
      const pessoas: string[] = [];
      for (const nome of nomes) {
        pessoas.push(await semearProfissional(b, c.empresa, { nome, servicos: [c.servico] }));
      }
      const barba = await semearServico(b, c.empresa, { nome: "Barba" });
      const corte = { id: c.servico, nome: "Corte" };
      const barbaRef = { id: barba, nome: "Barba" };
      const vinculosDe = (profissional: string) =>
        consulta<{ id: string; nome: string }>(
          m,
          `SELECT s.id, s.nome FROM public.profissionais_servicos ps
             JOIN public.servicos s ON s.id = ps.servico_id
            WHERE ps.profissional_id = $1 ORDER BY lower(s.nome), s.id`,
          [profissional],
        );
      const fimLaco = Date.now() + 20_000;
      let rodadas = 0;
      let mudancasConfirmadas = 0;
      const painelOk = [0, 0, 0];
      const erros: string[] = [];
      while (Date.now() < fimLaco && rodadas < 1000) {
        rodadas += 1;
        const par = rodadas % 2 === 0;
        // O `antes` é o que está no banco agora. O depois troca de um serviço para dois (ou volta).
        const antesDe: { id: string; nome: string }[][] = [];
        for (const pessoa of pessoas) {
          antesDe.push(await vinculosDe(pessoa));
        }
        const trocado = (antes: { id: string; nome: string }[]) =>
          antes.length === 1 ? [corte, barbaRef] : [corte];
        const itens: ItemMudanca[] = pessoas.map((pessoa, i) => ({
          alvo: "profissional",
          id: pessoa,
          nome: nomes[i] ?? "",
          antes: { servicos: antesDe[i] ?? [] },
          depois: { servicos: trocado(antesDe[i] ?? []) },
        }));
        const p = await preparar(m, {
          tipo: "mudar_equipe",
          itens,
          resumo: "Equipe das três pessoas",
          rotulo: "Equipe",
        });
        // O painel edita as mesmas três pessoas na mesma rodada. Nas rodadas pares ele troca o que a
        // mudança troca (a mudança só passa se chegar antes); nas ímpares ele regrava o que já está
        // (a mudança passa com certeza). Os dois caminhos brigam pelas mesmas linhas nos dois casos.
        const resultados = await Promise.allSettled([
          executar(m, p.acaoId),
          ...pessoas.map((pessoa, i) => {
            const antes = antesDe[i] ?? [];
            const alvo = par ? trocado(antes) : antes;
            return editarProfissionalComServicos(c.empresa, c.conta, pessoa, {
              nome: nomes[i] ?? "",
              servicoIds: alvo.map((s) => s.id),
            });
          }),
        ]);
        for (const [i, r] of resultados.entries()) {
          if (r.status === "rejected") {
            erros.push(String((r.reason as { code?: unknown } | null)?.code ?? "sem_codigo"));
          } else if (i > 0) {
            painelOk[i - 1] = (painelOk[i - 1] ?? 0) + 1;
          }
        }
        const exec = resultados[0] as
          | PromiseSettledResult<{ ok: boolean; estado?: string }>
          | undefined;
        if (exec?.status === "fulfilled" && exec.value.ok && exec.value.estado === "confirmada") {
          mudancasConfirmadas += 1;
        }
      }
      expect(erros.filter((codigo) => codigo === "40P01")).toEqual([]);
      expect(erros).toEqual([]);
      expect(rodadas).toBeGreaterThanOrEqual(10);
      expect(mudancasConfirmadas).toBeGreaterThan(0);
      expect(painelOk.every((n) => n > 0)).toBe(true);
    } finally {
      await fecharAmbiente(b);
    }
  }, 90_000);

  it("MP-K9 (D14) painel segura a secretária e pede a empresa: o painel consegue, sem 40P01; a mudança termina ja_alterado", async () => {
    const m = await mundo();
    // Estado de partida: sem endereço, e a linha da secretária existe.
    await painel(m, "UPDATE public.empresas SET endereco = NULL WHERE id = $1", [m.c.empresa]);
    await painel(
      m,
      "INSERT INTO public.secretaria_config (empresa_id) VALUES ($1) ON CONFLICT (empresa_id) DO NOTHING",
      [m.c.empresa],
    );
    const p = await preparar(m, {
      tipo: "mudar_atendimento",
      itens: [
        {
          alvo: "secretaria",
          antes: { tom: "informal" },
          depois: { tom: "formal" },
        },
        {
          alvo: "empresa",
          antes: { endereco: null },
          depois: { endereco: "Rua da mensagem, 9" },
        },
      ] as ItemMudanca[],
      resumo: "Atendimento",
      rotulo: "Atendimento",
    });
    const painelTx = await abrirTransacaoApp(m.c.empresa, m.c.conta);
    await painelTx.query(
      "UPDATE public.secretaria_config SET tom = 'informal' WHERE empresa_id = $1",
      [m.c.empresa],
    );
    const pid = await pidDe(painelTx);
    const execucao = executar(m, p.acaoId);
    await esperarBloqueioPor(a.dono, pid);
    // O painel pede a linha da empresa (salvar empresa): tem de conseguir enquanto segura a secretária.
    await painelTx.query("SELECT 1 FROM public.empresas WHERE id = $1 FOR UPDATE", [m.c.empresa]);
    await painelTx.query("UPDATE public.empresas SET endereco = 'Rua do painel, 1' WHERE id = $1", [
      m.c.empresa,
    ]);
    await painelTx.query("COMMIT");
    await painelTx.end();
    const r = await execucao;
    expect(r).toMatchObject({ ok: true, estado: "falhou", resultado: "ja_alterado" });
    expect(await contar(m, "mudancas_config")).toBe(0);
  });

  it("MP-K5b (C3, R4) painel segura as regras: a mudança espera e termina ja_alterado, sem sobrescrever o painel", async () => {
    const m = await mundo();
    const p = await preparar(m, {
      tipo: "mudar_desconto",
      itens: [
        { alvo: "regras", antes: { descontoMaximoPct: 10 }, depois: { descontoMaximoPct: 15 } },
      ] as ItemMudanca[],
      resumo: "Desconto da empresa.",
      rotulo: "Desconto",
    });
    const painelTx = await abrirTransacaoApp(m.c.empresa, m.c.conta);
    await painelTx.query(
      "UPDATE public.regras_orcamento SET desconto_maximo_pct = 20 WHERE empresa_id = $1",
      [m.c.empresa],
    );
    const pid = await pidDe(painelTx);
    const execucao = executar(m, p.acaoId);
    await esperarBloqueioPor(a.dono, pid);
    await painelTx.query("COMMIT");
    await painelTx.end();
    const r = await execucao;
    expect(r).toMatchObject({ ok: true, estado: "falhou", resultado: "ja_alterado" });
    expect(
      await consulta(
        m,
        "SELECT desconto_maximo_pct FROM public.regras_orcamento WHERE empresa_id = $1",
        [m.c.empresa],
      ),
    ).toEqual([{ desconto_maximo_pct: 20 }]);
    expect(await contar(m, "mudancas_config")).toBe(0);
  });

  it("MP-K5c (C3, R5) painel segura a secretária: a mudança espera e termina ja_alterado, sem sobrescrever o painel", async () => {
    const m = await mundo();
    await painel(
      m,
      "INSERT INTO public.secretaria_config (empresa_id) VALUES ($1) ON CONFLICT (empresa_id) DO NOTHING",
      [m.c.empresa],
    );
    await painel(m, "UPDATE public.secretaria_config SET tom = 'informal' WHERE empresa_id = $1", [
      m.c.empresa,
    ]);
    const p = await preparar(m, {
      tipo: "mudar_atendimento",
      itens: [
        { alvo: "secretaria", antes: { tom: "informal" }, depois: { tom: "formal" } },
      ] as ItemMudanca[],
      resumo: "Tom formal.",
      rotulo: "Tom",
    });
    const painelTx = await abrirTransacaoApp(m.c.empresa, m.c.conta);
    await painelTx.query(
      "UPDATE public.secretaria_config SET tom = 'formal', informar_precos = false WHERE empresa_id = $1",
      [m.c.empresa],
    );
    const pid = await pidDe(painelTx);
    const execucao = executar(m, p.acaoId);
    await esperarBloqueioPor(a.dono, pid);
    await painelTx.query("COMMIT");
    await painelTx.end();
    const r = await execucao;
    expect(r).toMatchObject({ ok: true, estado: "falhou", resultado: "ja_alterado" });
    expect(
      await consulta(
        m,
        "SELECT tom, informar_precos FROM public.secretaria_config WHERE empresa_id = $1",
        [m.c.empresa],
      ),
    ).toEqual([{ tom: "formal", informar_precos: false }]);
  });
});
