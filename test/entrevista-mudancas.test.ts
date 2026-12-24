import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { comCanalDeAuditoria } from "../src/db/canal-auditoria.ts";
import type { ComEmpresa, Transacao } from "../src/db/com-empresa.ts";
import { criarEntrevistaConfig, type EntrevistaConfig } from "../src/db/entrevista.ts";
import { ehMinimoRecusado } from "../src/db/ligacao-comum.ts";
import {
  criarMudancasConfig,
  type MudancasConfig,
  type ResultadoAplicar,
  type ResultadoDesfazer,
} from "../src/db/mudancas-config.ts";
import { criarSecretariaLigar } from "../src/db/secretaria-ligar.ts";
import type { ItemMudanca, TipoMudanca } from "../src/dominio/mudancas.ts";
import {
  type Ambiente,
  abrirAmbiente,
  cifradoDeTeste,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  inserirAgendamento,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import {
  avisosLigadaDe,
  comEmpresaComGancho,
  darNomeAtendente,
  ligarSecretaria,
} from "./ajudantes/ligar.ts";
import {
  abrirConversaDono,
  type MundoDono,
  mundoDono,
  semearConta,
} from "./ajudantes/modo-dono.ts";
import { avisosDe } from "./ajudantes/mudancas.ts";
import { cobrarOnline, ligarConexao, semearReserva } from "./ajudantes/pagamento.ts";
import { inserirConversaDireta, secretariaDe, telefoneReal } from "./ajudantes/secretaria.ts";

/**
 * Fatia 2.1c-2 PR B, etapa 2 (EM-A aplicar, EM-U desfazer, EM-M e-mail): as quatro mudanças novas
 * (criar_servicos, mudar_equipe, mudar_perguntas, ligar_secretaria) no PostgreSQL real, a conferência
 * de cada linha da tabela, a ida e volta, a ligação por mudança e o e-mail único da entrevista.
 * Preços em centavos exatos.
 */

let a: Ambiente;
let mudancas: MudancasConfig;
let entrevista: EntrevistaConfig;

beforeAll(async () => {
  a = await abrirAmbiente();
  mudancas = criarMudancasConfig({ comEmpresa: a.comEmpresa });
  entrevista = criarEntrevistaConfig({ comEmpresa: a.comEmpresa });
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

type Linha = Record<string, unknown>;
type Mundo = MundoDono;

/** Lê como a conta do mundo (o caminho da aplicação, com RLS). */
async function consulta<T extends Linha>(
  w: Mundo,
  sql: string,
  valores: unknown[] = [],
): Promise<T[]> {
  return comoDonoAtor(a.dono, w.empresa, w.conta, async (c) => {
    const { rows } = await c.query<T>(sql, valores);
    return rows;
  });
}

/** Muda o banco como o painel faria (sem o canal do Modo Dono). */
async function painel(w: Mundo, sql: string, valores: unknown[] = []): Promise<void> {
  await comoDonoAtor(a.dono, w.empresa, w.conta, async (c) => {
    await c.query(sql, valores);
  });
}

async function contar(
  w: Mundo,
  tabela:
    | "servicos"
    | "profissionais"
    | "profissionais_servicos"
    | "mudancas_config"
    | "avisos_email",
): Promise<number> {
  const r = await consulta<{ n: number }>(w, `SELECT count(*)::int AS n FROM public.${tabela}`);
  return Number(r[0]?.n);
}

/**
 * Retrato do que as mudanças mexem. Os vínculos entram sem o id de linha (um desfazer que recria
 * um vínculo tem outro id); o teste do id de linha lê `idsDosVinculos`.
 */
async function estado(w: Mundo) {
  return {
    servicos: await consulta(
      w,
      `SELECT id, nome, duracao_min, preco_centavos, tipo_preco, ativo, perguntas_orcamento
         FROM public.servicos ORDER BY id`,
    ),
    profissionais: await consulta(
      w,
      "SELECT id, nome, ativo FROM public.profissionais ORDER BY id",
    ),
    vinculos: await consulta(
      w,
      "SELECT profissional_id, servico_id FROM public.profissionais_servicos ORDER BY profissional_id, servico_id",
    ),
    secretaria: await consulta(
      w,
      `SELECT ligada, primeira_ligacao_em IS NOT NULL AS ja_ligou, informacoes_negocio
         FROM public.secretaria_config WHERE empresa_id = $1`,
      [w.empresa],
    ),
  };
}

async function idsDosVinculos(w: Mundo): Promise<Record<string, string>> {
  const linhas = await consulta<{ id: string; profissional_id: string; servico_id: string }>(
    w,
    "SELECT id, profissional_id, servico_id FROM public.profissionais_servicos",
  );
  return Object.fromEntries(linhas.map((l) => [`${l.profissional_id}:${l.servico_id}`, l.id]));
}

let sequenciaDaAcao = 1000;

/** Uma ação de origem gravada direto (formato de `acoes_dono`), no estado `executando` (o "sim"). */
async function acaoDe(w: Mundo, tipo: TipoMudanca): Promise<string> {
  const conversa = (await abrirConversaDono(w)).id;
  sequenciaDaAcao += 1;
  const seq = sequenciaDaAcao;
  return comoDonoAtor(a.dono, w.empresa, w.conta, async (c) => {
    await c.query(
      `UPDATE public.acoes_dono SET estado = 'descartada', resolvida_em = now()
        WHERE conversa_dono_id = $1 AND estado = 'aberta'`,
      [conversa],
    );
    await c.query(
      `UPDATE public.acoes_dono SET estado = 'interrompida', resolvida_em = now()
        WHERE conversa_dono_id = $1 AND estado = 'executando'`,
      [conversa],
    );
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO public.acoes_dono
         (empresa_id, conversa_dono_id, conta_id, tipo, dados, resumo, seq_resumo)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [
        w.empresa,
        conversa,
        w.conta,
        tipo,
        cifradoDeTeste(w.empresa, "acoes_dono.dados", `{"tipo":"${tipo}"}`),
        cifradoDeTeste(w.empresa, "acoes_dono.resumo", "resumo de teste da ação"),
        seq,
      ],
    );
    const id = String(rows[0]?.id);
    await c.query("UPDATE public.acoes_dono SET estado = 'executando' WHERE id = $1", [id]);
    return id;
  });
}

const RESUMO = "Mudança de teste";

/** `aplicar` como o Modo Dono chama: canal `modo_dono`, a conta como ator. */
async function aplicar(
  w: Mundo,
  tipo: TipoMudanca,
  itens: ItemMudanca[],
  o: { comEmpresa?: ComEmpresa; acao?: string } = {},
): Promise<ResultadoAplicar> {
  const acao = o.acao ?? (await acaoDe(w, tipo));
  const comEmpresa = o.comEmpresa ?? a.comEmpresa;
  return comCanalDeAuditoria("modo_dono", () =>
    comEmpresa(
      w.empresa,
      (tx) =>
        mudancas.aplicar(tx, {
          empresaId: w.empresa,
          contaId: w.conta,
          acaoId: acao,
          tipo,
          itens,
          resumo: RESUMO,
        }),
      { atorId: w.conta },
    ),
  );
}

async function desfazer(w: Mundo, mudancaId: string): Promise<ResultadoDesfazer> {
  return mudancas.desfazer(w.empresa, w.conta, mudancaId);
}

function ok(r: ResultadoAplicar): string {
  if (!r.ok) {
    throw new Error(`aplicar recusado: ${r.motivo}`);
  }
  return r.mudancaId;
}

/** O mundo com a secretária pronta para ligar: nome da atendente (serviço, horário e equipe já vêm). */
async function mundoPronto(): Promise<Mundo> {
  const w = await mundoDono(a);
  await darNomeAtendente(a, w.empresa);
  return w;
}

/**
 * O mundo com a secretária pronta, mas com o "Corte" renomeado: os 4 serviços do briefing
 * (com "Corte") não batem no nome que já existe. O id continua o mesmo (w.servico).
 */
async function mundoSemCorte(): Promise<Mundo> {
  const w = await mundoPronto();
  await painel(w, "UPDATE public.servicos SET nome = 'Corte antigo' WHERE id = $1", [w.servico]);
  return w;
}

/** Um serviço criado direto no banco (sem mudança), para a conferência. */
async function servicoDireto(w: Mundo, nome: string, ativo = true): Promise<string> {
  const id = randomUUID();
  await painel(
    w,
    `INSERT INTO public.servicos (id, empresa_id, nome, duracao_min, preco_centavos, ativo)
     VALUES ($1, $2, $3, 30, 4000, $4)`,
    [id, w.empresa, nome, ativo],
  );
  return id;
}

/** Os 4 serviços do briefing, cada um com a equipe "Ju" (`w.profissional`). */
function quatroServicos(
  w: Mundo,
  nomes = ["Corte", "Barba", "Corte com barba", "Sobrancelha"],
): ItemMudanca[] {
  const dados = [
    { nome: nomes[0] ?? "Corte", duracaoMin: 30, precoCentavos: 5000 },
    { nome: nomes[1] ?? "Barba", duracaoMin: 30, precoCentavos: 3500 },
    { nome: nomes[2] ?? "Corte com barba", duracaoMin: 60, precoCentavos: 7500 },
    { nome: nomes[3] ?? "Sobrancelha", duracaoMin: 10, precoCentavos: 1500 },
  ];
  const itens: ItemMudanca[] = [];
  for (const d of dados) {
    const id = randomUUID();
    itens.push({
      alvo: "servico",
      id,
      nome: d.nome,
      antes: null,
      depois: {
        nome: d.nome,
        duracaoMin: d.duracaoMin,
        precoCentavos: d.precoCentavos,
        tipoPreco: "fixo",
      },
    });
    itens.push({
      alvo: "servico_equipe",
      id,
      nome: d.nome,
      antes: [],
      depois: [w.profissional],
      nomes: ["Ju"],
    });
  }
  return itens;
}

/** Um serviço criado sem equipe. */
function servicoCriado(nome: string, precoCentavos = 5000): ItemMudanca {
  return {
    alvo: "servico",
    id: randomUUID(),
    nome,
    antes: null,
    depois: { nome, duracaoMin: 30, precoCentavos, tipoPreco: "fixo" },
  };
}

/** Um profissional criado com os serviços dados. */
function profissionalCriado(
  nome: string,
  servicos: readonly { id: string; nome: string }[],
): Extract<ItemMudanca, { alvo: "profissional"; antes: null }> {
  return { alvo: "profissional", id: randomUUID(), nome, antes: null, depois: { nome, servicos } };
}

/** Vínculos trocados de um profissional existente (antes e depois com os nomes). */
function vinculosTrocados(
  id: string,
  nome: string,
  antes: readonly { id: string; nome: string }[],
  depois: readonly { id: string; nome: string }[],
): ItemMudanca {
  return {
    alvo: "profissional",
    id,
    nome,
    antes: { servicos: antes },
    depois: { servicos: depois },
  };
}

/** Ligar (true) ou desligar (false) a secretária, como a mudança `ligar_secretaria`. */
function ligarItem(ligada: boolean): ItemMudanca {
  return { alvo: "secretaria", antes: { ligada: !ligada }, depois: { ligada } };
}

function precoItem(id: string, antes: number, depois: number, nome = "Corte"): ItemMudanca {
  return {
    alvo: "servico",
    id,
    nome,
    antes: { precoCentavos: antes },
    depois: { precoCentavos: depois },
  };
}

function mudancasComAvisoDaMudanca(linhas: Awaited<ReturnType<typeof avisosDe>>) {
  return linhas.filter((l) => l.mudanca_id !== null);
}

// -----------------------------------------------------------------------------------------------
// EM-A: aplicar
// -----------------------------------------------------------------------------------------------

describe("EM-A criar_servicos", () => {
  it("EM-A1: os 4 serviços do briefing saem com os preços certos, a equipe e são de dinheiro", async () => {
    const w = await mundoSemCorte();
    const r = await aplicar(w, "criar_servicos", quatroServicos(w));
    expect(r.ok).toBe(true);
    const novos = await consulta<{
      nome: string;
      duracao_min: number;
      preco_centavos: number;
      tipo_preco: string;
      ativo: boolean;
    }>(
      w,
      "SELECT nome, duracao_min, preco_centavos, tipo_preco, ativo FROM public.servicos WHERE id <> $1 ORDER BY nome",
      [w.servico],
    );
    expect(novos).toEqual([
      { nome: "Barba", duracao_min: 30, preco_centavos: 3500, tipo_preco: "fixo", ativo: true },
      { nome: "Corte", duracao_min: 30, preco_centavos: 5000, tipo_preco: "fixo", ativo: true },
      {
        nome: "Corte com barba",
        duracao_min: 60,
        preco_centavos: 7500,
        tipo_preco: "fixo",
        ativo: true,
      },
      {
        nome: "Sobrancelha",
        duracao_min: 10,
        preco_centavos: 1500,
        tipo_preco: "fixo",
        ativo: true,
      },
    ]);
    // A Ju já fazia o "Corte antigo"; agora faz os 4 novos também.
    expect(await contar(w, "profissionais_servicos")).toBe(5);
    const mudanca = await consulta<{ dinheiro: boolean }>(
      w,
      "SELECT dinheiro FROM public.mudancas_config ORDER BY criado_em DESC LIMIT 1",
    );
    expect(mudanca[0]?.dinheiro).toBe(true);
  });

  it("EM-A2: nome repetido dentro da própria lista (Barba e barba), no banco ou desativado: nome_repetido e nada gravado", async () => {
    const w = await mundoSemCorte();
    await servicoDireto(w, "Escova", false);
    const casos: ItemMudanca[][] = [
      quatroServicos(w, ["Corte", "Barba", "barba", "Sobrancelha"]),
      quatroServicos(w, ["Corte", "Barba", "Corte com barba", "Corte"]),
      quatroServicos(w, ["Escova", "Barba", "Corte com barba", "Sobrancelha"]),
    ];
    for (const itens of casos) {
      const antes = await estado(w);
      const r = await aplicar(w, "criar_servicos", itens);
      expect(r).toEqual({ ok: false, motivo: "nome_repetido" });
      expect(await estado(w)).toEqual(antes);
    }
  });

  it("EM-A3: 10 serviços com equipe passam; o desfazer desativa os 10 e os vínculos ficam", async () => {
    const w = await mundoSemCorte();
    const itens: ItemMudanca[] = [];
    for (let i = 1; i <= 10; i += 1) {
      const id = randomUUID();
      itens.push({
        alvo: "servico",
        id,
        nome: `Serviço ${i}`,
        antes: null,
        depois: {
          nome: `Serviço ${i}`,
          duracaoMin: 30,
          precoCentavos: 1000 * i,
          tipoPreco: "fixo",
        },
      });
      itens.push({
        alvo: "servico_equipe",
        id,
        nome: `Serviço ${i}`,
        antes: [],
        depois: [w.profissional],
        nomes: ["Ju"],
      });
    }
    const r = await aplicar(w, "criar_servicos", itens);
    expect(r.ok).toBe(true);
    const mudancaId = ok(r);
    expect(await contar(w, "profissionais_servicos")).toBe(11);
    const d = await desfazer(w, mudancaId);
    expect(d.ok).toBe(true);
    const ativos = await consulta<{ n: number }>(
      w,
      "SELECT count(*)::int AS n FROM public.servicos WHERE nome LIKE 'Serviço %' AND ativo = false",
    );
    expect(ativos[0]?.n).toBe(10);
    expect(await contar(w, "profissionais_servicos")).toBe(11);
  });

  it("EM-A4: 11 serviços (sem equipe) passam da lista de 10 criados: dado_invalido", async () => {
    const w = await mundoSemCorte();
    const itens = Array.from({ length: 11 }, (_, i) => servicoCriado(`Extra ${i + 1}`));
    const antes = await estado(w);
    expect(await aplicar(w, "criar_servicos", itens)).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(await estado(w)).toEqual(antes);
  });
});

describe("EM-A conferência: cada linha da tabela recusa e não grava nada", () => {
  it("EM-A5a: profissional criado com id que já existe: ja_alterado", async () => {
    const w = await mundoPronto();
    const antes = await estado(w);
    const item: ItemMudanca = {
      alvo: "profissional",
      id: w.profissional,
      nome: "Nova",
      antes: null,
      depois: { nome: "Nova", servicos: [{ id: w.servico, nome: "Corte" }] },
    };
    expect(await aplicar(w, "mudar_equipe", [item])).toEqual({ ok: false, motivo: "ja_alterado" });
    expect(await estado(w)).toEqual(antes);
  });

  it("EM-A5b: profissional criado com nome de outro (ativo ou não, sem diferença de maiúsculas): nome_repetido", async () => {
    const w = await mundoPronto();
    const antes = await estado(w);
    const r = await aplicar(w, "mudar_equipe", [
      profissionalCriado("ju", [{ id: w.servico, nome: "Corte" }]),
    ]);
    expect(r).toEqual({ ok: false, motivo: "nome_repetido" });
    expect(await estado(w)).toEqual(antes);
  });

  it("EM-A5c: profissional criado com serviço da lista que não existe: nao_encontrado", async () => {
    const w = await mundoPronto();
    const antes = await estado(w);
    const r = await aplicar(w, "mudar_equipe", [
      profissionalCriado("Bia", [{ id: randomUUID(), nome: "Fantasma" }]),
    ]);
    expect(r).toEqual({ ok: false, motivo: "nao_encontrado" });
    expect(await estado(w)).toEqual(antes);
  });

  it("EM-A5d: profissional criado com serviço da lista desativado: ja_alterado", async () => {
    const w = await mundoPronto();
    const inativo = await servicoDireto(w, "Escova", false);
    const antes = await estado(w);
    const r = await aplicar(w, "mudar_equipe", [
      profissionalCriado("Bia", [{ id: inativo, nome: "Escova" }]),
    ]);
    expect(r).toEqual({ ok: false, motivo: "ja_alterado" });
    expect(await estado(w)).toEqual(antes);
  });

  it("EM-A5e: vínculos de profissional que não existe: nao_encontrado", async () => {
    const w = await mundoPronto();
    const antes = await estado(w);
    const r = await aplicar(w, "mudar_equipe", [
      vinculosTrocados(
        randomUUID(),
        "Fantasma",
        [{ id: w.servico, nome: "Corte" }],
        [{ id: randomUUID(), nome: "Outro" }],
      ),
    ]);
    expect(r).toEqual({ ok: false, motivo: "nao_encontrado" });
    expect(await estado(w)).toEqual(antes);
  });

  it("EM-A5f: vínculos de profissional desativado, ao aplicar: ja_alterado", async () => {
    const w = await mundoPronto();
    const extra = await servicoDireto(w, "Barba");
    await painel(w, "UPDATE public.profissionais SET ativo = false WHERE id = $1", [
      w.profissional,
    ]);
    const antes = await estado(w);
    const r = await aplicar(w, "mudar_equipe", [
      vinculosTrocados(
        w.profissional,
        "Ju",
        [{ id: w.servico, nome: "Corte" }],
        [
          { id: w.servico, nome: "Corte" },
          { id: extra, nome: "Barba" },
        ],
      ),
    ]);
    expect(r).toEqual({ ok: false, motivo: "ja_alterado" });
    expect(await estado(w)).toEqual(antes);
  });

  it("EM-A5g: conjunto de serviços do banco diferente do antes (divergência): ja_alterado, e nada gravado", async () => {
    const w = await mundoPronto();
    const extra = await servicoDireto(w, "Barba");
    const antes = await estado(w);
    // O banco tem o Corte; o item diz que a Ju não fazia nada.
    const r = await aplicar(w, "mudar_equipe", [
      vinculosTrocados(w.profissional, "Ju", [], [{ id: extra, nome: "Barba" }]),
    ]);
    expect(r).toEqual({ ok: false, motivo: "ja_alterado" });
    expect(await estado(w)).toEqual(antes);
  });

  it("EM-A5h: serviço acrescentado aos vínculos que está desativado, ao aplicar: ja_alterado", async () => {
    const w = await mundoPronto();
    const inativo = await servicoDireto(w, "Escova", false);
    const antes = await estado(w);
    const r = await aplicar(w, "mudar_equipe", [
      vinculosTrocados(
        w.profissional,
        "Ju",
        [{ id: w.servico, nome: "Corte" }],
        [
          { id: w.servico, nome: "Corte" },
          { id: inativo, nome: "Escova" },
        ],
      ),
    ]);
    expect(r).toEqual({ ok: false, motivo: "ja_alterado" });
    expect(await estado(w)).toEqual(antes);
  });

  it("EM-A5i: serviço acrescentado aos vínculos que não existe: nao_encontrado", async () => {
    const w = await mundoPronto();
    const antes = await estado(w);
    const r = await aplicar(w, "mudar_equipe", [
      vinculosTrocados(
        w.profissional,
        "Ju",
        [{ id: w.servico, nome: "Corte" }],
        [
          { id: w.servico, nome: "Corte" },
          { id: randomUUID(), nome: "Fantasma" },
        ],
      ),
    ]);
    expect(r).toEqual({ ok: false, motivo: "nao_encontrado" });
    expect(await estado(w)).toEqual(antes);
  });

  it("EM-A5j: perguntas de serviço que não existe: nao_encontrado", async () => {
    const w = await mundoPronto();
    const antes = await estado(w);
    const r = await aplicar(w, "mudar_perguntas", [
      {
        alvo: "servico_perguntas",
        id: randomUUID(),
        nome: "Fantasma",
        antes: [],
        depois: ["Tem alergia?"],
      },
    ]);
    expect(r).toEqual({ ok: false, motivo: "nao_encontrado" });
    expect(await estado(w)).toEqual(antes);
  });

  it("EM-A5k: lista de perguntas do banco diferente do antes (a ordem conta): ja_alterado", async () => {
    const w = await mundoPronto();
    await painel(w, "UPDATE public.servicos SET perguntas_orcamento = $2::text[] WHERE id = $1", [
      w.servico,
      ["Tem alergia?", "Qual o tamanho?"],
    ]);
    const antes = await estado(w);
    const r = await aplicar(w, "mudar_perguntas", [
      {
        alvo: "servico_perguntas",
        id: w.servico,
        nome: "Corte",
        antes: ["Qual o tamanho?", "Tem alergia?"],
        depois: ["Tem alergia?"],
      },
    ]);
    expect(r).toEqual({ ok: false, motivo: "ja_alterado" });
    expect(await estado(w)).toEqual(antes);
  });

  it("EM-A5l: secretária ligada diferente do antes (desligar com o banco desligado): ja_alterado", async () => {
    const w = await mundoPronto();
    const antes = await estado(w);
    const r = await aplicar(w, "ligar_secretaria", [ligarItem(false)]);
    expect(r).toEqual({ ok: false, motivo: "ja_alterado" });
    expect(await estado(w)).toEqual(antes);
  });
});

describe("EM-A conferência: regras que só valem ao aplicar, e precedência", () => {
  it("EM-A5m: no desfazer, profissional ou serviço desativado não impede a volta", async () => {
    const w = await mundoPronto();
    const barba = await servicoDireto(w, "Escova");
    // Aplica: a Ju deixa o Corte e passa a fazer a Escova.
    const m = ok(
      await aplicar(w, "mudar_equipe", [
        vinculosTrocados(
          w.profissional,
          "Ju",
          [{ id: w.servico, nome: "Corte antigo" }],
          [{ id: barba, nome: "Escova" }],
        ),
      ]),
    );
    // Depois: a Escova é desativada e a Ju também. O desfazer volta o Corte, sem recusar.
    await painel(w, "UPDATE public.servicos SET ativo = false WHERE id = $1", [barba]);
    await painel(w, "UPDATE public.profissionais SET ativo = false WHERE id = $1", [
      w.profissional,
    ]);
    const d = await desfazer(w, m);
    expect(d.ok).toBe(true);
    const vinculos = await consulta<{ servico_id: string }>(
      w,
      "SELECT servico_id FROM public.profissionais_servicos WHERE profissional_id = $1",
      [w.profissional],
    );
    expect(vinculos.map((v) => v.servico_id)).toEqual([w.servico]);
  });

  it("EM-A5n: divergência tem precedência sobre minimo_incompleto (ligar com o banco já ligado e sem o mínimo)", async () => {
    const w = await mundoPronto();
    await ligarSecretaria(a, w.empresa);
    await painel(w, "UPDATE public.servicos SET ativo = false WHERE id = $1", [w.servico]);
    const antes = await estado(w);
    const r = await aplicar(w, "ligar_secretaria", [ligarItem(true)]);
    expect(r).toEqual({ ok: false, motivo: "ja_alterado" });
    expect(await estado(w)).toEqual(antes);
  });
});

describe("EM-A ida e volta e vínculos", () => {
  it("EM-A6: ida e volta dos quatro tipos: o estado volta igual (no criado: desativado)", async () => {
    const w = await mundoSemCorte();
    const extra = await servicoDireto(w, "Escova");
    const antes = await estado(w);

    // mudar_equipe: troca os vínculos da Ju (o "Corte antigo" sai, a Escova entra).
    const trocar = await aplicar(w, "mudar_equipe", [
      vinculosTrocados(
        w.profissional,
        "Ju",
        [{ id: w.servico, nome: "Corte antigo" }],
        [{ id: extra, nome: "Escova" }],
      ),
    ]);
    const m1 = ok(trocar);
    expect((await estado(w)).vinculos).toEqual([
      { profissional_id: w.profissional, servico_id: extra },
    ]);
    expect((await desfazer(w, m1)).ok).toBe(true);
    expect(await estado(w)).toEqual(antes);

    // mudar_perguntas: a lista do Corte.
    const perguntas = await aplicar(w, "mudar_perguntas", [
      {
        alvo: "servico_perguntas",
        id: w.servico,
        nome: "Corte",
        antes: [],
        depois: ["Qual o tamanho do cabelo?"],
      },
    ]);
    const m2 = ok(perguntas);
    expect((await desfazer(w, m2)).ok).toBe(true);
    expect(await estado(w)).toEqual(antes);

    // criar_servicos: os criados ficam desativados (e os vínculos ficam); o resto igual.
    const criados = await aplicar(w, "criar_servicos", quatroServicos(w));
    const m3 = ok(criados);
    expect((await desfazer(w, m3)).ok).toBe(true);
    const depois = await estado(w);
    expect(depois.servicos.filter((s) => s.ativo)).toEqual(antes.servicos);
    expect(depois.servicos).toHaveLength(antes.servicos.length + 4);
    expect(depois.vinculos).toHaveLength(antes.vinculos.length + 4);
    expect(depois.vinculos).toEqual(expect.arrayContaining(antes.vinculos));
    expect(depois.profissionais).toEqual(antes.profissionais);

    // mudar_equipe com profissional criado: a Bia volta desativada, nunca apagada.
    const bia = profissionalCriado("Bia", [{ id: w.servico, nome: "Corte" }]);
    const criadoBia = await aplicar(w, "mudar_equipe", [bia]);
    const m4 = ok(criadoBia);
    expect((await desfazer(w, m4)).ok).toBe(true);
    const comBia = await estado(w);
    expect(comBia.profissionais).toEqual(
      expect.arrayContaining([{ id: bia.id, nome: "Bia", ativo: false }]),
    );
    expect(comBia.profissionais).toHaveLength(antes.profissionais.length + 1);

    // ligar_secretaria: liga (o mínimo está completo); desfazer desliga e a primeira ligação fica.
    const ligou = await aplicar(w, "ligar_secretaria", [ligarItem(true)]);
    const m5 = ok(ligou);
    expect(
      (
        await consulta(w, "SELECT ligada FROM public.secretaria_config WHERE empresa_id = $1", [
          w.empresa,
        ])
      )[0],
    ).toEqual({ ligada: true });
    expect((await desfazer(w, m5)).ok).toBe(true);
    const secretaria = await consulta<{ ligada: boolean; ja_ligou: boolean }>(
      w,
      "SELECT ligada, primeira_ligacao_em IS NOT NULL AS ja_ligou FROM public.secretaria_config WHERE empresa_id = $1",
      [w.empresa],
    );
    expect(secretaria).toEqual([{ ligada: false, ja_ligou: true }]);
  });

  it("EM-A7: vínculo que ficou nos dois lados mantém o mesmo id de linha antes e depois", async () => {
    const w = await mundoPronto();
    const extra = await servicoDireto(w, "Barba");
    const ids = await idsDosVinculos(w);
    const corteAntes = ids[`${w.profissional}:${w.servico}`];
    expect(corteAntes).toBeDefined();
    const r = await aplicar(w, "mudar_equipe", [
      vinculosTrocados(
        w.profissional,
        "Ju",
        [{ id: w.servico, nome: "Corte" }],
        [
          { id: w.servico, nome: "Corte" },
          { id: extra, nome: "Barba" },
        ],
      ),
    ]);
    ok(r);
    const depois = await idsDosVinculos(w);
    expect(depois[`${w.profissional}:${w.servico}`]).toBe(corteAntes);
    expect(depois[`${w.profissional}:${extra}`]).toBeDefined();
  });

  it("EM-A8: desfazer profissional criado com atendimento confirmado futuro: tem_agendamento e segue ativo; só com atendimento no passado: desativa", async () => {
    const w = await mundoPronto();
    const futura = profissionalCriado("Bia", [{ id: w.servico, nome: "Corte" }]);
    const passada = profissionalCriado("Dani", [{ id: w.servico, nome: "Corte" }]);
    const mBia = ok(await aplicar(w, "mudar_equipe", [futura]));
    const mDani = ok(await aplicar(w, "mudar_equipe", [passada]));

    await inserirAgendamento(a, {
      empresa: w.empresa,
      profissional: futura.id,
      servico: w.servico,
      inicio: sp(diaDeHoje(3), "10:00"),
      fim: sp(diaDeHoje(3), "10:30"),
    });
    await inserirAgendamento(a, {
      empresa: w.empresa,
      profissional: passada.id,
      servico: w.servico,
      inicio: sp(diaDeHoje(-3), "10:00"),
      fim: sp(diaDeHoje(-3), "10:30"),
    });

    expect(await desfazer(w, mBia)).toEqual({ ok: false, motivo: "tem_agendamento" });
    const bia = await consulta<{ ativo: boolean }>(
      w,
      "SELECT ativo FROM public.profissionais WHERE nome = 'Bia'",
    );
    expect(bia).toEqual([{ ativo: true }]);
    expect((await desfazer(w, mDani)).ok).toBe(true);
    const dani = await consulta<{ ativo: boolean }>(
      w,
      "SELECT ativo FROM public.profissionais WHERE nome = 'Dani'",
    );
    expect(dani).toEqual([{ ativo: false }]);
  });

  it("EM-A8b: reserva proposta pelo link (serviço que cobra) segura a desativação: tem_agendamento e a profissional segue ativa", async () => {
    const w = await mundoPronto();
    await cobrarOnline(a, w.empresa, w.servico);
    const conexao = await ligarConexao(a, w.empresa);
    const bia = profissionalCriado("Bia", [{ id: w.servico, nome: "Corte" }]);
    const mBia = ok(await aplicar(w, "mudar_equipe", [bia]));
    await semearReserva(
      a,
      {
        empresa: w.empresa,
        servicoPago: w.servico,
        servicoLivre: w.servico,
        profissional: bia.id,
        conexao,
      },
      {
        inicio: sp(diaDeHoje(4), "11:00"),
        fim: sp(diaDeHoje(4), "11:30"),
        telefone: "11999990001",
      },
    );

    expect(await desfazer(w, mBia)).toEqual({ ok: false, motivo: "tem_agendamento" });
    const biaAtiva = await consulta<{ ativo: boolean }>(
      w,
      "SELECT ativo FROM public.profissionais WHERE nome = 'Bia'",
    );
    expect(biaAtiva).toEqual([{ ativo: true }]);
  });
});

describe("EM-A ligar por mudança", () => {
  it("EM-A9: com o mínimo, ligar grava 1 aviso por dono, tira a fila do WhatsApp; desfazer desliga sem apagar o aviso", async () => {
    const w = await mundoPronto();
    await semearConta(a, w.empresa);
    const conversa = await inserirConversaDireta(a, w.empresa, {
      telefone: telefoneReal(1),
      canal: "whatsapp",
    });
    await secretariaDe(a).conversas.gravarMensagemCliente(w.empresa, conversa, "pendente de antes");

    const r = await aplicar(w, "ligar_secretaria", [ligarItem(true)]);
    expect(r).toEqual({ ok: true, mudancaId: expect.any(String), avisos: 2 });
    const id = ok(r);
    expect(
      await consulta(
        w,
        "SELECT ligada, primeira_ligacao_em IS NOT NULL AS ja FROM public.secretaria_config WHERE empresa_id = $1",
        [w.empresa],
      ),
    ).toEqual([{ ligada: true, ja: true }]);
    expect(await avisosLigadaDe(a, w.empresa)).toHaveLength(2);
    const pendentes = await consulta<{ n: number }>(
      w,
      "SELECT count(*)::int AS n FROM public.mensagens WHERE autor = 'cliente' AND processada_em IS NULL",
    );
    expect(pendentes[0]?.n).toBe(0);

    expect((await desfazer(w, id)).ok).toBe(true);
    const ligada = await consulta<{ ligada: boolean }>(
      w,
      "SELECT ligada FROM public.secretaria_config WHERE empresa_id = $1",
      [w.empresa],
    );
    expect(ligada).toEqual([{ ligada: false }]);
    expect(await avisosLigadaDe(a, w.empresa)).toHaveLength(2);
  });

  it("EM-A10: ligar faltando cada um dos 4 itens: minimo_incompleto, nada ligado e nenhum aviso", async () => {
    // Nome da atendente
    const semNome = await mundoDono(a);
    expect(await aplicar(semNome, "ligar_secretaria", [ligarItem(true)])).toEqual({
      ok: false,
      motivo: "minimo_incompleto",
    });

    // Serviço
    const semServico = await mundoPronto();
    await painel(semServico, "UPDATE public.servicos SET ativo = false WHERE id = $1", [
      semServico.servico,
    ]);
    expect(await aplicar(semServico, "ligar_secretaria", [ligarItem(true)])).toEqual({
      ok: false,
      motivo: "minimo_incompleto",
    });

    // Horário
    const semHorario = await mundoPronto();
    await painel(semHorario, "DELETE FROM public.horarios_funcionamento WHERE empresa_id = $1", [
      semHorario.empresa,
    ]);
    expect(await aplicar(semHorario, "ligar_secretaria", [ligarItem(true)])).toEqual({
      ok: false,
      motivo: "minimo_incompleto",
    });

    // Equipe
    const semEquipe = await mundoPronto();
    await painel(semEquipe, "UPDATE public.profissionais SET ativo = false WHERE id = $1", [
      semEquipe.profissional,
    ]);
    expect(await aplicar(semEquipe, "ligar_secretaria", [ligarItem(true)])).toEqual({
      ok: false,
      motivo: "minimo_incompleto",
    });

    for (const w of [semNome, semServico, semHorario, semEquipe]) {
      const s = await consulta<{ ligada: boolean }>(
        w,
        "SELECT ligada FROM public.secretaria_config WHERE empresa_id = $1",
        [w.empresa],
      );
      expect(s.every((x) => x.ligada === false)).toBe(true);
      expect(await avisosLigadaDe(a, w.empresa)).toHaveLength(0);
    }
  });

  it("EM-A11: desligar e desfazer sem o mínimo (único serviço desativado no meio): minimo_incompleto, segue desligada", async () => {
    const w = await mundoPronto();
    await ligarSecretaria(a, w.empresa);
    const desliga = ok(await aplicar(w, "ligar_secretaria", [ligarItem(false)]));
    await painel(w, "UPDATE public.servicos SET ativo = false WHERE id = $1", [w.servico]);
    expect(await desfazer(w, desliga)).toEqual({ ok: false, motivo: "minimo_incompleto" });
    const s = await consulta<{ ligada: boolean }>(
      w,
      "SELECT ligada FROM public.secretaria_config WHERE empresa_id = $1",
      [w.empresa],
    );
    expect(s).toEqual([{ ligada: false }]);
  });

  it("EM-A12: desligar e desfazer com o mínimo religa, e nenhum aviso novo sai", async () => {
    const w = await mundoPronto();
    await ligarSecretaria(a, w.empresa);
    const avisosAntes = (await avisosLigadaDe(a, w.empresa)).length;
    const desliga = ok(await aplicar(w, "ligar_secretaria", [ligarItem(false)]));
    expect((await desfazer(w, desliga)).ok).toBe(true);
    const s = await consulta<{ ligada: boolean }>(
      w,
      "SELECT ligada FROM public.secretaria_config WHERE empresa_id = $1",
      [w.empresa],
    );
    expect(s).toEqual([{ ligada: true }]);
    expect(await avisosLigadaDe(a, w.empresa)).toHaveLength(avisosAntes);
  });

  it("EM-A13: corrida: o painel desativa o único serviço entre o mínimo lido e o UPDATE (gancho): minimo_incompleto, sem exceção", async () => {
    const w = await mundoPronto();
    const gancho = comEmpresaComGancho(
      a,
      (texto) => texto.includes("app.minimo_da_secretaria()"),
      async () => {
        await painel(w, "UPDATE public.servicos SET ativo = false WHERE id = $1", [w.servico]);
      },
    );
    const r = await aplicar(w, "ligar_secretaria", [ligarItem(true)], { comEmpresa: gancho });
    expect(r).toEqual({ ok: false, motivo: "minimo_incompleto" });
    const s = await consulta<{ ligada: boolean }>(
      w,
      "SELECT ligada FROM public.secretaria_config WHERE empresa_id = $1",
      [w.empresa],
    );
    expect(s).toEqual([{ ligada: false }]);
  });

  it("EM-A14: corrida: ligar do painel e mudança ligar_secretaria juntas, primeira vez, 2 donos: 2 avisos no total; a segunda termina sem erro", async () => {
    const w = await mundoPronto();
    await semearConta(a, w.empresa);
    const acao = await acaoDe(w, "ligar_secretaria");
    const ligacao = criarSecretariaLigar({ comEmpresa: a.comEmpresa });
    const [painelR, mudancaR] = await Promise.all([
      ligacao.ligar(w.empresa, w.conta),
      aplicar(w, "ligar_secretaria", [ligarItem(true)], { acao }),
    ]);
    expect(await avisosLigadaDe(a, w.empresa)).toHaveLength(2);
    if (mudancaR.ok) {
      expect(painelR).toEqual({ ok: true, primeira: false });
      expect(mudancaR.avisos).toBe(2);
    } else {
      expect(mudancaR).toEqual({ ok: false, motivo: "ja_alterado" });
      expect(painelR).toEqual({ ok: true, primeira: true });
    }
  });
});

// -----------------------------------------------------------------------------------------------
// EM-U: desfazer (versão mais nova e leitura tolerante)
// -----------------------------------------------------------------------------------------------

describe("EM-U leitura tolerante", () => {
  it("EM-U1: tipo e itens que esta versão não conhece: listar e ler não lançam; legivel false; desfazer: versao_nova sem gravar", async () => {
    const w = await mundoPronto();
    const acaoUm = await acaoDe(w, "mudar_preco");
    const acaoDois = await acaoDe(w, "mudar_preco");
    await comoDonoAtor(a.dono, w.empresa, w.conta, async (c) => {
      // Só para semear: o CHECK de tipo e o gatilho de validação saem nesta transação e voltam
      // com NOT VALID (a linha antiga fica como está, como numa versão mais nova).
      await c.query("ALTER TABLE public.mudancas_config DISABLE TRIGGER mudancas_config_2_valida");
      await c.query(
        "ALTER TABLE public.mudancas_config DROP CONSTRAINT mudancas_config_tipo_valido",
      );
      await c.query(
        `INSERT INTO public.mudancas_config
           (empresa_id, origem, acao_id, conta_id, autor_nome, tipo, itens, dinheiro, resumo)
         VALUES ($1, 'modo_dono', $2, $3, 'Dona Ju', 'mudar_do_futuro', '[{"alvo":"nada"}]'::jsonb, false, 'do futuro')`,
        [w.empresa, acaoUm, w.conta],
      );
      await c.query(
        `INSERT INTO public.mudancas_config
           (empresa_id, origem, acao_id, conta_id, autor_nome, tipo, itens, dinheiro, resumo)
         VALUES ($1, 'modo_dono', $2, $3, 'Dona Ju', 'mudar_preco', '[{"alvo":"nada"}]'::jsonb, false, 'itens do futuro')`,
        [w.empresa, acaoDois, w.conta],
      );
      await c.query(
        `ALTER TABLE public.mudancas_config ADD CONSTRAINT mudancas_config_tipo_valido CHECK (tipo IN (
           'mudar_preco', 'criar_servico', 'mudar_servico', 'mudar_horario',
           'mudar_desconto', 'mudar_informacao', 'mudar_atendimento',
           'criar_servicos', 'mudar_equipe', 'mudar_perguntas', 'ligar_secretaria',
           'guardar_resposta', 'mudar_resposta')) NOT VALID`,
      );
      await c.query("ALTER TABLE public.mudancas_config ENABLE TRIGGER mudancas_config_2_valida");
    });
    const pagina = await mudancas.listar(w.empresa);
    const ilegiveis = pagina.mudancas.filter((m) => m.legivel === false);
    expect(ilegiveis).toHaveLength(2);
    for (const m of ilegiveis) {
      expect(m.itens).toEqual([]);
      expect(m.linhas).toEqual([]);
      expect(m.avisoNaLigacao).toBe(false);
      const lida = await mudancas.ler(w.empresa, m.id);
      expect(lida?.legivel).toBe(false);
      expect(await desfazer(w, m.id)).toEqual({ ok: false, motivo: "versao_nova" });
    }
    expect(await contar(w, "mudancas_config")).toBe(2);
  });
});

// -----------------------------------------------------------------------------------------------
// EM-M: o e-mail único da entrevista
// -----------------------------------------------------------------------------------------------

describe("EM-M um e-mail só", () => {
  it("EM-M1: entrevista em andamento e nunca ligada: mudar preço não grava aviso (aviso_na_ligacao), e ligar depois manda 1 por dono com o preço final", async () => {
    const w = await mundoPronto();
    await semearConta(a, w.empresa);
    await entrevista.iniciar(w.empresa, w.conta, "barbearia");

    const r = await aplicar(w, "mudar_preco", [precoItem(w.servico, 5000, 5500)]);
    expect(r).toEqual({ ok: true, mudancaId: expect.any(String), avisos: 0 });
    const linha = await consulta<{ dinheiro: boolean; aviso_na_ligacao: boolean }>(
      w,
      "SELECT dinheiro, aviso_na_ligacao FROM public.mudancas_config",
    );
    expect(linha).toEqual([{ dinheiro: true, aviso_na_ligacao: true }]);
    expect(await contar(w, "avisos_email")).toBe(0);

    await ligarSecretaria(a, w.empresa);
    const ligadas = await avisosLigadaDe(a, w.empresa);
    expect(ligadas).toHaveLength(2);
    const conteudo = ligadas[0]?.conteudo as {
      servicos: { nome: string; precoCentavos: number }[];
    };
    expect(conteudo.servicos.find((s) => s.nome === "Corte")?.precoCentavos).toBe(5500);
  });

  it("EM-M2: sem entrevista, ou com a entrevista concluída, ou já ligada uma vez: 1 aviso por dono e por mudança, aviso_na_ligacao false", async () => {
    // Sem entrevista
    const sem = await mundoPronto();
    await semearConta(a, sem.empresa);
    await aplicar(sem, "mudar_preco", [precoItem(sem.servico, 5000, 5500)]);
    const avisosSem = mudancasComAvisoDaMudanca(await avisosDe(a, sem.empresa));
    expect(avisosSem).toHaveLength(2);
    expect(
      await consulta<{ aviso_na_ligacao: boolean }>(
        sem,
        "SELECT aviso_na_ligacao FROM public.mudancas_config",
      ),
    ).toEqual([{ aviso_na_ligacao: false }]);

    // Entrevista concluída
    const concluida = await mundoPronto();
    await semearConta(a, concluida.empresa);
    await entrevista.iniciar(concluida.empresa, concluida.conta, "salao");
    expect(await entrevista.concluir(concluida.empresa, concluida.conta)).toBe(true);
    await aplicar(concluida, "mudar_preco", [precoItem(concluida.servico, 5000, 5500)]);
    expect(mudancasComAvisoDaMudanca(await avisosDe(a, concluida.empresa))).toHaveLength(2);
    expect(
      await consulta<{ aviso_na_ligacao: boolean }>(
        concluida,
        "SELECT aviso_na_ligacao FROM public.mudancas_config",
      ),
    ).toEqual([{ aviso_na_ligacao: false }]);

    // Já ligada uma vez (e desligada agora), com a entrevista ainda em andamento
    const ja = await mundoPronto();
    await semearConta(a, ja.empresa);
    await entrevista.iniciar(ja.empresa, ja.conta, "oficina");
    await ligarSecretaria(a, ja.empresa);
    ok(await aplicar(ja, "ligar_secretaria", [ligarItem(false)]));
    await aplicar(ja, "mudar_preco", [precoItem(ja.servico, 5000, 5500)]);
    const avisosJa = mudancasComAvisoDaMudanca(await avisosDe(a, ja.empresa));
    expect(avisosJa).toHaveLength(2);
    expect(
      (
        await consulta<{ aviso_na_ligacao: boolean }>(
          ja,
          "SELECT aviso_na_ligacao FROM public.mudancas_config WHERE dinheiro AND origem = 'modo_dono' ORDER BY criado_em DESC LIMIT 1",
        )
      )[0],
    ).toEqual({ aviso_na_ligacao: false });
  });

  it("EM-M3: mudança que não é dinheiro durante a entrevista: 0 avisos, aviso_na_ligacao false", async () => {
    const w = await mundoPronto();
    await entrevista.iniciar(w.empresa, w.conta, "barbearia");
    const r = await aplicar(w, "mudar_informacao", [
      {
        alvo: "secretaria",
        antes: { informacoesNegocio: null },
        depois: { informacoesNegocio: "Atendemos de segunda a sábado." },
      },
    ]);
    expect(r).toEqual({ ok: true, mudancaId: expect.any(String), avisos: 0 });
    expect(await contar(w, "avisos_email")).toBe(0);
    expect(
      await consulta<{ aviso_na_ligacao: boolean }>(
        w,
        "SELECT aviso_na_ligacao FROM public.mudancas_config",
      ),
    ).toEqual([{ aviso_na_ligacao: false }]);
  });

  it("EM-M4: empresa B com entrevista em andamento e A sem: A recebe o aviso como hoje; B não", async () => {
    const wA = await mundoPronto();
    const wB = await mundoPronto();
    await semearConta(a, wA.empresa);
    await semearConta(a, wB.empresa);
    await entrevista.iniciar(wB.empresa, wB.conta, "barbearia");

    const rA = await aplicar(wA, "mudar_preco", [precoItem(wA.servico, 5000, 5500)]);
    expect(rA).toEqual({ ok: true, mudancaId: expect.any(String), avisos: 2 });
    const rB = await aplicar(wB, "mudar_preco", [precoItem(wB.servico, 5000, 5500)]);
    expect(rB).toEqual({ ok: true, mudancaId: expect.any(String), avisos: 0 });
    expect(mudancasComAvisoDaMudanca(await avisosDe(a, wA.empresa))).toHaveLength(2);
    expect(await contar(wB, "avisos_email")).toBe(0);
  });
});

// -----------------------------------------------------------------------------------------------
// EM-B: cobrança na reserva (etapa 3 da B1)
// -----------------------------------------------------------------------------------------------

/** Serviço fixo de 5000 com a cobrança na reserva ligada, e a conexão de pagamento da empresa. */
async function servicoQueCobra(w: Mundo): Promise<void> {
  await painel(
    w,
    "UPDATE public.servicos SET tipo_preco = 'fixo', preco_centavos = 5000 WHERE id = $1",
    [w.servico],
  );
  await cobrarOnline(a, w.empresa, w.servico);
  await ligarConexao(a, w.empresa);
}

/** Tira o Corte do preço fixo (só a forma muda), como `mudar_preco` faz pelo Modo Dono. */
function passarParaSobOrcamento(id: string): ItemMudanca[] {
  return [
    {
      alvo: "servico",
      id,
      nome: "Corte",
      antes: { tipoPreco: "fixo" },
      depois: { tipoPreco: "sob_orcamento" },
    },
  ];
}

/** Os itens gravados da mudança, como o histórico os guarda (jsonb). */
async function itensGravados(
  w: Mundo,
  mudancaId: string,
): Promise<{ antes: Linha | null; depois: Linha }[]> {
  const r = await consulta<{ itens: { antes: Linha | null; depois: Linha }[] }>(
    w,
    "SELECT itens FROM public.mudancas_config WHERE id = $1",
    [mudancaId],
  );
  return r[0]?.itens ?? [];
}

async function servicoNoBanco(w: Mundo) {
  const r = await consulta<{ tipo_preco: string; preco_centavos: number; cobrar_online: boolean }>(
    w,
    "SELECT tipo_preco, preco_centavos, cobrar_online FROM public.servicos WHERE id = $1",
    [w.servico],
  );
  return r[0];
}

async function flagsDaMudanca(w: Mundo, mudancaId: string) {
  const r = await consulta<{ dinheiro: boolean; aviso_na_ligacao: boolean }>(
    w,
    "SELECT dinheiro, aviso_na_ligacao FROM public.mudancas_config WHERE id = $1",
    [mudancaId],
  );
  return r[0];
}

describe("EM-B cobrança na reserva (etapa 3)", () => {
  it("EM-B1: entrevista em andamento e nunca ligada: tirar o preço fixo desliga a cobrança na mesma mudança e não manda aviso agora", async () => {
    const w = await mundoPronto();
    await semearConta(a, w.empresa);
    await servicoQueCobra(w);
    await entrevista.iniciar(w.empresa, w.conta, "barbearia");

    const r = await aplicar(w, "mudar_preco", passarParaSobOrcamento(w.servico));
    expect(r).toEqual({ ok: true, mudancaId: expect.any(String), avisos: 0 });
    const id = ok(r);
    const itens = await itensGravados(w, id);
    expect(itens).toHaveLength(1);
    expect(itens[0]?.antes).toEqual({ tipoPreco: "fixo", cobrarOnline: true });
    expect(itens[0]?.depois).toEqual({ tipoPreco: "sob_orcamento", cobrarOnline: false });
    expect(await flagsDaMudanca(w, id)).toEqual({ dinheiro: true, aviso_na_ligacao: true });
    expect(await servicoNoBanco(w)).toEqual({
      tipo_preco: "sob_orcamento",
      preco_centavos: 5000,
      cobrar_online: false,
    });
    expect(await contar(w, "avisos_email")).toBe(0);
  });

  it("EM-B2: desfazer a EM-B1 (com a conexão de pagamento ligada) volta a preço fixo de 5000 e religa a cobrança", async () => {
    const w = await mundoPronto();
    await servicoQueCobra(w);
    await entrevista.iniciar(w.empresa, w.conta, "barbearia");
    const id = ok(await aplicar(w, "mudar_preco", passarParaSobOrcamento(w.servico)));

    expect(await desfazer(w, id)).toEqual({ ok: true, mudancaId: expect.any(String) });
    expect(await servicoNoBanco(w)).toEqual({
      tipo_preco: "fixo",
      preco_centavos: 5000,
      cobrar_online: true,
    });
  });

  it("EM-B3: criar_servicos com 2 serviços de preço fixo acima de zero: os dois nascem com a cobrança desligada, e nenhum item leva cobrarOnline", async () => {
    const w = await mundoPronto();
    const id = ok(
      await aplicar(w, "criar_servicos", [
        servicoCriado("Pacote A", 5000),
        servicoCriado("Pacote B", 7000),
      ]),
    );
    expect(
      await consulta(
        w,
        "SELECT nome, tipo_preco, cobrar_online FROM public.servicos WHERE nome IN ('Pacote A', 'Pacote B') ORDER BY nome",
      ),
    ).toEqual([
      { nome: "Pacote A", tipo_preco: "fixo", cobrar_online: false },
      { nome: "Pacote B", tipo_preco: "fixo", cobrar_online: false },
    ]);
    expect(JSON.stringify(await itensGravados(w, id))).not.toContain("cobrarOnline");
  });

  it("EM-B4: mudar_perguntas em serviço que cobra: perguntas gravadas, cobrança segue ligada, itens sem cobrarOnline e dinheiro false", async () => {
    const w = await mundoPronto();
    await servicoQueCobra(w);
    const id = ok(
      await aplicar(w, "mudar_perguntas", [
        {
          alvo: "servico_perguntas",
          id: w.servico,
          nome: "Corte",
          antes: [],
          depois: ["Qual o tamanho?"],
        },
      ]),
    );
    expect(
      await consulta(w, "SELECT perguntas_orcamento FROM public.servicos WHERE id = $1", [
        w.servico,
      ]),
    ).toEqual([{ perguntas_orcamento: ["Qual o tamanho?"] }]);
    expect(await servicoNoBanco(w)).toEqual({
      tipo_preco: "fixo",
      preco_centavos: 5000,
      cobrar_online: true,
    });
    expect(JSON.stringify(await itensGravados(w, id))).not.toContain("cobrarOnline");
    expect(await flagsDaMudanca(w, id)).toEqual({ dinheiro: false, aviso_na_ligacao: false });
  });

  it("EM-B5: a mesma mudança de EM-B1 sem entrevista: aviso_na_ligacao false e um aviso por dono ativo (2 aqui)", async () => {
    const w = await mundoPronto();
    await semearConta(a, w.empresa);
    await servicoQueCobra(w);

    const r = await aplicar(w, "mudar_preco", passarParaSobOrcamento(w.servico));
    expect(r).toEqual({ ok: true, mudancaId: expect.any(String), avisos: 2 });
    const id = ok(r);
    expect(await flagsDaMudanca(w, id)).toEqual({ dinheiro: true, aviso_na_ligacao: false });
    expect(mudancasComAvisoDaMudanca(await avisosDe(a, w.empresa))).toHaveLength(2);
    expect(await servicoNoBanco(w)).toMatchObject({ cobrar_online: false });
  });
});

/** Registra o SQL e os valores que a transação envia (sem mudar nada): prova a ordem das travas (D14). */
function registrando(
  tx: Transacao,
  enviados: { texto: string; valores: readonly unknown[] }[],
): Transacao {
  return {
    query: <L extends Linha = Linha>(texto: string, valores?: readonly unknown[]) => {
      enviados.push({ texto, valores: valores ?? [] });
      return tx.query<L>(texto, valores);
    },
  };
}

describe("EM-L: travas e recusa do mínimo (mutantes de ordem, classe e condição)", () => {
  it("EM-L1 (D14) a trava da fila da empresa usa a classe 7306; os serviços e os profissionais são travados com ORDER BY id FOR NO KEY UPDATE antes da conferência", async () => {
    const w = await mundoPronto();
    const extra = await servicoDireto(w, "Barba");
    const enviados: { texto: string; valores: readonly unknown[] }[] = [];
    const comEnvio: ComEmpresa = (empresa, fn, opcoes) =>
      a.comEmpresa(empresa, (tx) => fn(registrando(tx, enviados)), opcoes);

    const preco = await aplicar(w, "mudar_preco", [precoItem(w.servico, 5000, 5500)], {
      comEmpresa: comEnvio,
    });
    expect(preco.ok).toBe(true);
    expect(
      enviados.some((e) => e.texto.includes("pg_advisory_xact_lock") && e.valores[0] === 7306),
    ).toBe(true);
    expect(
      enviados.some((e) =>
        /FROM public\.servicos\s+WHERE id = ANY\(\$1::uuid\[\]\)\s+ORDER BY id FOR NO KEY UPDATE/.test(
          e.texto,
        ),
      ),
    ).toBe(true);

    enviados.length = 0;
    const equipe = await aplicar(
      w,
      "mudar_equipe",
      [
        vinculosTrocados(
          w.profissional,
          "Ju",
          [{ id: w.servico, nome: "Corte" }],
          [
            { id: w.servico, nome: "Corte" },
            { id: extra, nome: "Barba" },
          ],
        ),
      ],
      { comEmpresa: comEnvio },
    );
    expect(equipe.ok).toBe(true);
    expect(
      enviados.some((e) =>
        /FROM public\.profissionais\s+WHERE id = ANY\(\$1::uuid\[\]\)\s+ORDER BY id FOR NO KEY UPDATE/.test(
          e.texto,
        ),
      ),
    ).toBe(true);
  });

  it("EM-L2 só a restrição do mínimo (secretaria_config_minimo, 23514) vira minimo_incompleto; outro 23514 não", () => {
    expect(ehMinimoRecusado({ code: "23514", constraint: "secretaria_config_minimo" })).toBe(true);
    expect(ehMinimoRecusado({ code: "23514", constraint: "horarios_inicio_antes_do_fim" })).toBe(
      false,
    );
    expect(ehMinimoRecusado({ code: "23505", constraint: "secretaria_config_minimo" })).toBe(false);
    expect(ehMinimoRecusado(null)).toBe(false);
  });

  it("EM-L3 só ligar exige o mínimo: desligar com o mínimo incompleto (sem serviço ativo) passa e grava ligada false", async () => {
    const w = await mundoPronto();
    const ligou = await aplicar(w, "ligar_secretaria", [ligarItem(true)]);
    expect(ligou.ok).toBe(true);
    await painel(w, "UPDATE public.servicos SET ativo = false WHERE empresa_id = $1", [w.empresa]);
    const desligou = await aplicar(w, "ligar_secretaria", [ligarItem(false)]);
    expect(desligou.ok).toBe(true);
    expect(
      await consulta<{ ligada: boolean }>(
        w,
        "SELECT ligada FROM public.secretaria_config WHERE empresa_id = $1",
        [w.empresa],
      ),
    ).toEqual([{ ligada: false }]);
  });
});

// -----------------------------------------------------------------------------------------------
// Revisão 1 (achados 2 a 7): as lacunas que os mutantes da revisão deixaram vivas
// -----------------------------------------------------------------------------------------------

describe("EM-C revisão 1: lacunas de cobertura da conferência e da leitura", () => {
  it("EM-C2: entrevista em andamento numa empresa sem linha de secretaria_config (a empresa nova): a mudança de preço não manda aviso agora", async () => {
    const w = await mundoDono(a);
    await entrevista.iniciar(w.empresa, w.conta, "barbearia");
    const linhasDaSecretaria = await consulta<{ n: number }>(
      w,
      "SELECT count(*)::int AS n FROM public.secretaria_config WHERE empresa_id = $1",
      [w.empresa],
    );
    expect(linhasDaSecretaria).toEqual([{ n: 0 }]);

    const r = await aplicar(w, "mudar_preco", [precoItem(w.servico, 5000, 5500)]);
    expect(r).toEqual({ ok: true, mudancaId: expect.any(String), avisos: 0 });
    expect(await contar(w, "avisos_email")).toBe(0);
    expect(
      await consulta<{ aviso_na_ligacao: boolean }>(
        w,
        "SELECT aviso_na_ligacao FROM public.mudancas_config",
      ),
    ).toEqual([{ aviso_na_ligacao: true }]);
  });

  it("EM-C3: vínculos com o mesmo número de serviços mas outros (Barba no antes, Corte no banco): ja_alterado, e nada gravado", async () => {
    const w = await mundoPronto();
    const barba = await servicoDireto(w, "Barba");
    const escova = await servicoDireto(w, "Escova");
    const antes = await estado(w);
    // Mesmo tamanho (1 e 1), outro serviço: a conferência tem de olhar os ids, não só a contagem.
    const r = await aplicar(w, "mudar_equipe", [
      vinculosTrocados(
        w.profissional,
        "Ju",
        [{ id: barba, nome: "Barba" }],
        [{ id: escova, nome: "Escova" }],
      ),
    ]);
    expect(r).toEqual({ ok: false, motivo: "ja_alterado" });
    expect(await estado(w)).toEqual(antes);
  });

  it("EM-C4: profissional ligado a um serviço desativado que segue na lista, mais um serviço novo ativo: ok (só o novo entra na conferência)", async () => {
    const w = await mundoPronto();
    const escova = await servicoDireto(w, "Escova");
    const barba = await servicoDireto(w, "Barba");
    await painel(
      w,
      "INSERT INTO public.profissionais_servicos (empresa_id, profissional_id, servico_id) VALUES ($1, $2, $3)",
      [w.empresa, w.profissional, escova],
    );
    await painel(w, "UPDATE public.servicos SET ativo = false WHERE id = $1", [escova]);
    const r = await aplicar(w, "mudar_equipe", [
      vinculosTrocados(
        w.profissional,
        "Ju",
        [
          { id: w.servico, nome: "Corte" },
          { id: escova, nome: "Escova" },
        ],
        [
          { id: w.servico, nome: "Corte" },
          { id: escova, nome: "Escova" },
          { id: barba, nome: "Barba" },
        ],
      ),
    ]);
    expect(r).toEqual({ ok: true, mudancaId: expect.any(String), avisos: 0 });
    const vinculos = await consulta<{ servico_id: string }>(
      w,
      "SELECT servico_id FROM public.profissionais_servicos WHERE profissional_id = $1",
      [w.profissional],
    );
    expect(vinculos.map((v) => v.servico_id).sort()).toEqual([w.servico, escova, barba].sort());
  });

  it("EM-C5: desfazer profissional criado que o painel desativou depois: ja_alterado com a linha da situação, e nada gravado", async () => {
    const w = await mundoPronto();
    const bia = profissionalCriado("Bia", [{ id: w.servico, nome: "Corte" }]);
    const m = ok(await aplicar(w, "mudar_equipe", [bia]));
    await painel(w, "UPDATE public.profissionais SET ativo = false WHERE id = $1", [bia.id]);
    const antes = await estado(w);

    const r = await desfazer(w, m);
    expect(r.ok).toBe(false);
    if (r.ok) {
      throw new Error("o desfazer deveria recusar");
    }
    expect(r.motivo).toBe("ja_alterado");
    expect(r).toMatchObject({
      atual: expect.arrayContaining([expect.objectContaining({ rotulo: "Bia: situação" })]),
    });
    expect(await estado(w)).toEqual(antes);
  });

  it("EM-C6a: duas pessoas criadas na mesma lista, com nomes que só diferem em maiúsculas (Bia e bia): nome_repetido, e nada gravado", async () => {
    const w = await mundoPronto();
    const antes = await estado(w);
    const r = await aplicar(w, "mudar_equipe", [
      profissionalCriado("Bia", [{ id: w.servico, nome: "Corte" }]),
      profissionalCriado("bia", [{ id: w.servico, nome: "Corte" }]),
    ]);
    expect(r).toEqual({ ok: false, motivo: "nome_repetido" });
    expect(await estado(w)).toEqual(antes);
  });

  it("EM-C6b: outra conexão cria o mesmo nome depois da conferência e antes da gravação: nome_repetido (e não exceção), e só a outra Bia fica", async () => {
    const w = await mundoPronto();
    const antes = await estado(w);
    const comCorrida = comEmpresaComGancho(
      a,
      (texto) => texto.includes("FROM public.profissionais WHERE lower(nome)"),
      async (_tx, empresa) => {
        await comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
          await c.query(
            "INSERT INTO public.profissionais (empresa_id, nome, ativo) VALUES ($1, 'Bia', true)",
            [empresa],
          );
        });
      },
    );
    const r = await aplicar(
      w,
      "mudar_equipe",
      [profissionalCriado("Bia", [{ id: w.servico, nome: "Corte" }])],
      {
        comEmpresa: comCorrida,
      },
    );
    expect(r).toEqual({ ok: false, motivo: "nome_repetido" });
    const bias = await consulta<{ n: number }>(
      w,
      "SELECT count(*)::int AS n FROM public.profissionais WHERE lower(nome) = 'bia'",
    );
    expect(bias).toEqual([{ n: 1 }]);
    expect((await estado(w)).profissionais).toHaveLength(antes.profissionais.length + 1);
  });

  it("EM-C7: tipo que esta versão não conhece, com itens que leem: legivel false (na leitura e na lista), e o desfazer recusa com versao_nova", async () => {
    const w = await mundoPronto();
    const acao = await acaoDe(w, "mudar_preco");
    const itensLegiveis = JSON.stringify([precoItem(w.servico, 5000, 5500)]);
    const id = await comoDonoAtor(a.dono, w.empresa, w.conta, async (c) => {
      // Como EM-U1: o CHECK de tipo sai nesta transação e volta com NOT VALID.
      await c.query("ALTER TABLE public.mudancas_config DISABLE TRIGGER mudancas_config_2_valida");
      await c.query(
        "ALTER TABLE public.mudancas_config DROP CONSTRAINT mudancas_config_tipo_valido",
      );
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO public.mudancas_config
           (empresa_id, origem, acao_id, conta_id, autor_nome, tipo, itens, dinheiro, resumo)
         VALUES ($1, 'modo_dono', $2, $3, 'Dona Ju', 'mudar_do_futuro', $4::jsonb, true, 'do futuro')
         RETURNING id`,
        [w.empresa, acao, w.conta, itensLegiveis],
      );
      await c.query(
        `ALTER TABLE public.mudancas_config ADD CONSTRAINT mudancas_config_tipo_valido CHECK (tipo IN (
           'mudar_preco', 'criar_servico', 'mudar_servico', 'mudar_horario',
           'mudar_desconto', 'mudar_informacao', 'mudar_atendimento',
           'criar_servicos', 'mudar_equipe', 'mudar_perguntas', 'ligar_secretaria',
           'guardar_resposta', 'mudar_resposta')) NOT VALID`,
      );
      await c.query("ALTER TABLE public.mudancas_config ENABLE TRIGGER mudancas_config_2_valida");
      return String(rows[0]?.id);
    });
    const lida = await mudancas.ler(w.empresa, id);
    expect(lida?.legivel).toBe(false);
    expect(lida?.itens).toEqual([]);
    const listada = (await mudancas.listar(w.empresa)).mudancas.find((x) => x.id === id);
    expect(listada?.legivel).toBe(false);
    expect(await desfazer(w, id)).toEqual({ ok: false, motivo: "versao_nova" });
  });
});
