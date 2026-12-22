import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { comCanalDeAuditoria } from "../src/db/canal-auditoria.ts";
import type { ComEmpresa, OpcoesComEmpresa, Transacao } from "../src/db/com-empresa.ts";
import {
  criarMudancasConfig,
  MUDANCAS_POR_PAGINA,
  type MudancasConfig,
  type ResultadoAplicar,
  type ResultadoDesfazer,
} from "../src/db/mudancas-config.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { descreverItens, type ItemMudanca, type TipoMudanca } from "../src/dominio/mudancas.ts";
import {
  type Ambiente,
  abrirAmbiente,
  abrirTransacaoApp,
  cifradoDeTeste,
  comoDonoAtor,
  diaDeHoje,
  erroDe,
  fecharAmbiente,
  inserirAgendamento,
  limparTudo,
  semearServico,
  sp,
} from "./ajudantes/agenda.ts";
import {
  abrirConversaDono,
  auditoriaComCanal,
  type CenaDono,
  cenaDono,
  lerComoConta,
  type MundoDono,
  mundoDono,
  semearConta,
} from "./ajudantes/modo-dono.ts";
import { semearPedido } from "./ajudantes/orcamentos.ts";

/**
 * Fatia 2.1c-1 (PR A, MP-A, MP-U, MP-L): o módulo de dados `src/db/mudancas-config.ts` no
 * PostgreSQL real. `aplicar` roda dentro de `comCanalDeAuditoria("modo_dono")`, como o Modo Dono.
 *
 * A ação de origem é uma linha de `acoes_dono` gravada direto (o `prepararMudanca` só existe a
 * partir de 3.6, depois deste módulo; a linha tem o mesmo formato).
 *
 * `mudar_desconto` aceita `descontoMaximoPct` e `limiteDonoCentavos` nas regras (ruling B1 da
 * revisão 1): os casos de limite estão em MP-A1, MP-A3, MP-A15 e MP-U12.
 */

let a: Ambiente;
let mudancas: MudancasConfig;

beforeAll(async () => {
  a = await abrirAmbiente();
  mudancas = criarMudancasConfig({ comEmpresa: a.comEmpresa });
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const RESUMO = "Corte: preço de R$ 50,00 para R$ 55,00";
let sequencia = 0;

type Linha = Record<string, unknown>;
type Servico = {
  nome: string;
  duracao_min: number;
  preco_centavos: number;
  tipo_preco: string;
  ativo: boolean;
  descricao: string | null;
  desconto_maximo_pct: number | null;
};
type Secretaria = {
  nome_atendente: string | null;
  tom: string;
  informar_precos: boolean;
  informacoes_negocio: string | null;
  versao: number;
};
type Regras = {
  desconto_maximo_pct: number;
  limite_dono_centavos: number | null;
  validade_dias: number;
};

/** Lê como a conta do mundo (o caminho da aplicação, com RLS). */
async function consulta<T extends Linha>(
  w: MundoDono,
  sql: string,
  valores: unknown[] = [],
): Promise<T[]> {
  return lerComoConta<T>(a, w.empresa, w.conta, sql, valores);
}

/** Muda o banco como o painel faria (sem canal de auditoria do Modo Dono). */
async function painel(w: MundoDono, sql: string, valores: unknown[] = []): Promise<void> {
  await comoDonoAtor(a.dono, w.empresa, w.conta, async (c) => {
    await c.query(sql, valores);
  });
}

async function servico(w: MundoDono, id: string): Promise<Servico> {
  const r = await consulta<Servico>(
    w,
    `SELECT nome, duracao_min, preco_centavos, tipo_preco, ativo, descricao, desconto_maximo_pct
       FROM public.servicos WHERE id = $1`,
    [id],
  );
  const linha = r[0];
  if (!linha) {
    throw new Error("serviço sumiu");
  }
  return linha;
}

async function precoDe(w: MundoDono, id: string): Promise<number> {
  return (await servico(w, id)).preco_centavos;
}

async function secretariaDe(w: MundoDono): Promise<Secretaria | null> {
  const r = await consulta<Secretaria>(
    w,
    `SELECT nome_atendente, tom, informar_precos, informacoes_negocio, versao
       FROM public.secretaria_config WHERE empresa_id = $1`,
    [w.empresa],
  );
  return r[0] ?? null;
}

async function regrasDe(w: MundoDono): Promise<Regras | null> {
  const r = await consulta<Regras>(
    w,
    `SELECT desconto_maximo_pct, limite_dono_centavos, validade_dias
       FROM public.regras_orcamento WHERE empresa_id = $1`,
    [w.empresa],
  );
  return r[0] ?? null;
}

async function contarMudancas(w: MundoDono): Promise<number> {
  const r = await consulta<{ n: number }>(
    w,
    "SELECT count(*)::int AS n FROM public.mudancas_config",
  );
  return Number(r[0]?.n);
}

async function contarAvisos(w: MundoDono): Promise<number> {
  const r = await consulta<{ n: number }>(w, "SELECT count(*)::int AS n FROM public.avisos_email");
  return Number(r[0]?.n);
}

/** Uma ação de origem gravada direto, da conta dada (formato de `acoes_dono`, estado executando). */
async function acaoDe(
  w: MundoDono,
  tipo: TipoMudanca,
  conta: ContaId = w.conta,
  conversaId?: string,
): Promise<string> {
  const conversa = conversaId ?? (await abrirConversaDono(w)).id;
  sequencia += 1;
  const seq = sequencia;
  return comoDonoAtor(a.dono, w.empresa, conta, async (c) => {
    // Uma ação aberta por conversa (acoes_dono_uma_ativa_idx): a anterior é descartada antes.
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
        conta,
        tipo,
        cifradoDeTeste(w.empresa, "acoes_dono.dados", `{"tipo":"${tipo}"}`),
        cifradoDeTeste(w.empresa, "acoes_dono.resumo", "resumo de teste da ação"),
        seq,
      ],
    );
    const id = String(rows[0]?.id);
    // O "sim" da ação (D17): `aplicar` só grava com a ação `executando`.
    await c.query("UPDATE public.acoes_dono SET estado = 'executando' WHERE id = $1", [id]);
    return id;
  });
}

/** `aplicar` como o Modo Dono chama: no canal `modo_dono`, com a conta como ator. */
async function aplicarNa(
  w: MundoDono,
  acaoId: string,
  tipo: TipoMudanca,
  itens: ItemMudanca[],
  resumo: string = RESUMO,
  conta: ContaId = w.conta,
): Promise<ResultadoAplicar> {
  return comCanalDeAuditoria("modo_dono", () =>
    a.comEmpresa(
      w.empresa,
      (tx) =>
        mudancas.aplicar(tx, { empresaId: w.empresa, contaId: conta, acaoId, tipo, itens, resumo }),
      { atorId: conta },
    ),
  );
}

async function aplicar(
  w: MundoDono,
  tipo: TipoMudanca,
  itens: ItemMudanca[],
  resumo: string = RESUMO,
): Promise<ResultadoAplicar> {
  return aplicarNa(w, await acaoDe(w, tipo), tipo, itens, resumo);
}

function idDe(r: ResultadoAplicar): string {
  if (!r.ok) {
    throw new Error(`aplicar recusado: ${r.motivo}`);
  }
  return r.mudancaId;
}

async function desfazer(
  w: MundoDono,
  mudancaId: string,
  conta: ContaId = w.conta,
): Promise<ResultadoDesfazer> {
  return mudancas.desfazer(w.empresa, conta, mudancaId);
}

/**
 * O `comEmpresa` com os três caminhos por índice desligados na transação (T3): a ordem da listagem
 * tem de vir do `ORDER BY`, não do índice que dá a ordem por acaso.
 */
const comSemIndice: ComEmpresa = <T>(
  empresaId: EmpresaId,
  fn: (tx: Transacao) => Promise<T>,
  opcoes?: OpcoesComEmpresa,
): Promise<T> =>
  a.comEmpresa(
    empresaId,
    async (tx) => {
      await tx.query("SET LOCAL enable_indexscan = off");
      await tx.query("SET LOCAL enable_indexonlyscan = off");
      await tx.query("SET LOCAL enable_bitmapscan = off");
      return fn(tx);
    },
    opcoes,
  );

function precoItem(id: string, antes: number, depois: number, nome = "Corte"): ItemMudanca {
  return {
    alvo: "servico",
    id,
    nome,
    antes: { precoCentavos: antes },
    depois: { precoCentavos: depois },
  };
}

describe("MP-A: aplicar (ida e volta, travas, avisos, auditoria, entradas)", () => {
  it("MP-A1 preço: 5000 para 5500 e de volta, com 2 linhas no histórico", async () => {
    const w = await mundoDono(a);
    const id = idDe(await aplicar(w, "mudar_preco", [precoItem(w.servico, 5000, 5500)]));
    expect(await precoDe(w, w.servico)).toBe(5500);
    expect(await desfazer(w, id)).toEqual({ ok: true, mudancaId: expect.any(String) });
    expect(await precoDe(w, w.servico)).toBe(5000);
    expect(await contarMudancas(w)).toBe(2);
  });

  it("MP-A1 nome e duração: 'Corte' para 'Corte masculino' e 30 para 45 min, e de volta", async () => {
    const w = await mundoDono(a);
    const item: ItemMudanca = {
      alvo: "servico",
      id: w.servico,
      nome: "Corte",
      antes: { nome: "Corte", duracaoMin: 30 },
      depois: { nome: "Corte masculino", duracaoMin: 45 },
    };
    const id = idDe(await aplicar(w, "mudar_servico", [item]));
    expect(await servico(w, w.servico)).toMatchObject({ nome: "Corte masculino", duracao_min: 45 });
    await desfazer(w, id);
    expect(await servico(w, w.servico)).toMatchObject({ nome: "Corte", duracao_min: 30 });
  });

  it("MP-A1 desativar e reativar, e de volta", async () => {
    const w = await mundoDono(a);
    const desativar: ItemMudanca = {
      alvo: "servico",
      id: w.servico,
      nome: "Corte",
      antes: { ativo: true },
      depois: { ativo: false },
    };
    const id = idDe(await aplicar(w, "mudar_servico", [desativar]));
    expect((await servico(w, w.servico)).ativo).toBe(false);
    await desfazer(w, id);
    expect((await servico(w, w.servico)).ativo).toBe(true);
    const reativar: ItemMudanca = {
      alvo: "servico",
      id: w.servico,
      nome: "Corte",
      antes: { ativo: false },
      depois: { ativo: true },
    };
    await painel(w, "UPDATE public.servicos SET ativo = false WHERE id = $1", [w.servico]);
    const id2 = idDe(await aplicar(w, "mudar_servico", [reativar]));
    expect((await servico(w, w.servico)).ativo).toBe(true);
    await desfazer(w, id2);
    expect((await servico(w, w.servico)).ativo).toBe(false);
  });

  it("MP-A1 forma de cobrança: fixo para a partir de, e de volta", async () => {
    const w = await mundoDono(a);
    const item: ItemMudanca = {
      alvo: "servico",
      id: w.servico,
      nome: "Corte",
      antes: { tipoPreco: "fixo" },
      depois: { tipoPreco: "a_partir_de" },
    };
    const id = idDe(await aplicar(w, "mudar_preco", [item]));
    expect((await servico(w, w.servico)).tipo_preco).toBe("a_partir_de");
    await desfazer(w, id);
    expect((await servico(w, w.servico)).tipo_preco).toBe("fixo");
  });

  it("MP-A1 desconto do serviço: null para 15, e de volta", async () => {
    const w = await mundoDono(a);
    const item: ItemMudanca = {
      alvo: "servico",
      id: w.servico,
      nome: "Corte",
      antes: { descontoMaximoPct: null },
      depois: { descontoMaximoPct: 15 },
    };
    const id = idDe(await aplicar(w, "mudar_desconto", [item]));
    expect((await servico(w, w.servico)).desconto_maximo_pct).toBe(15);
    await desfazer(w, id);
    expect((await servico(w, w.servico)).desconto_maximo_pct).toBeNull();
  });

  it("MP-A1 desconto das regras: 10 para 15, e de volta", async () => {
    const w = await cenaDono(a);
    const item: ItemMudanca = {
      alvo: "regras",
      antes: { descontoMaximoPct: 10 },
      depois: { descontoMaximoPct: 15 },
    };
    const id = idDe(await aplicar(w, "mudar_desconto", [item]));
    expect((await regrasDe(w))?.desconto_maximo_pct).toBe(15);
    await desfazer(w, id);
    expect((await regrasDe(w))?.desconto_maximo_pct).toBe(10);
  });

  it("MP-A1 atendente, tom e informar preços, e de volta", async () => {
    const w = await mundoDono(a);
    const item: ItemMudanca = {
      alvo: "secretaria",
      antes: { nomeAtendente: null, tom: "informal", informarPrecos: true },
      depois: { nomeAtendente: "Ana", tom: "formal", informarPrecos: false },
    };
    const id = idDe(await aplicar(w, "mudar_atendimento", [item]));
    expect(await secretariaDe(w)).toMatchObject({
      nome_atendente: "Ana",
      tom: "formal",
      informar_precos: false,
    });
    await desfazer(w, id);
    expect(await secretariaDe(w)).toMatchObject({
      nome_atendente: null,
      tom: "informal",
      informar_precos: true,
    });
  });

  it("MP-A1 informações do negócio, e de volta", async () => {
    const w = await mundoDono(a);
    const item: ItemMudanca = {
      alvo: "secretaria",
      antes: { informacoesNegocio: null },
      depois: { informacoesNegocio: "Atendemos com hora marcada." },
    };
    const id = idDe(await aplicar(w, "mudar_informacao", [item]));
    expect((await secretariaDe(w))?.informacoes_negocio).toBe("Atendemos com hora marcada.");
    await desfazer(w, id);
    expect((await secretariaDe(w))?.informacoes_negocio).toBeNull();
  });

  it("MP-A1 endereço, e de volta", async () => {
    const w = await mundoDono(a);
    const item: ItemMudanca = {
      alvo: "empresa",
      antes: { endereco: null },
      depois: { endereco: "Rua das Flores, 10" },
    };
    const id = idDe(await aplicar(w, "mudar_atendimento", [item]));
    const endereco = async (): Promise<string | null> =>
      (await consulta<{ endereco: string | null }>(w, "SELECT endereco FROM public.empresas"))[0]
        ?.endereco ?? null;
    expect(await endereco()).toBe("Rua das Flores, 10");
    await desfazer(w, id);
    expect(await endereco()).toBeNull();
  });

  it("MP-A1 horário do sábado, e de volta", async () => {
    const w = await mundoDono(a);
    const item: ItemMudanca = {
      alvo: "horario",
      dia: 6,
      antes: [
        { inicio: "09:00", fim: "12:00" },
        { inicio: "13:00", fim: "18:00" },
      ],
      depois: [{ inicio: "09:00", fim: "14:00" }],
    };
    const sabado = async (): Promise<Linha[]> =>
      consulta(
        w,
        `SELECT to_char(inicio, 'HH24:MI') AS inicio, to_char(fim, 'HH24:MI') AS fim
           FROM public.horarios_funcionamento WHERE dia_semana = 6 ORDER BY inicio`,
      );
    const id = idDe(await aplicar(w, "mudar_horario", [item]));
    expect(await sabado()).toEqual([{ inicio: "09:00", fim: "14:00" }]);
    await desfazer(w, id);
    expect(await sabado()).toEqual([
      { inicio: "09:00", fim: "12:00" },
      { inicio: "13:00", fim: "18:00" },
    ]);
  });

  it("MP-A2 preço 5000 para 5500 e desfazer: exatos, e a segunda linha aponta para a primeira", async () => {
    const w = await mundoDono(a);
    const id = idDe(await aplicar(w, "mudar_preco", [precoItem(w.servico, 5000, 5500)]));
    await desfazer(w, id);
    expect(await precoDe(w, w.servico)).toBe(5000);
    const linhas = await consulta<{ origem: string; desfaz_id: string | null }>(
      w,
      "SELECT origem, desfaz_id FROM public.mudancas_config ORDER BY criado_em, id",
    );
    expect(linhas.map((l) => l.origem)).toEqual(["modo_dono", "desfazer"]);
    expect(linhas[1]?.desfaz_id).toBe(id);
  });

  it("MP-A1 limite do dono das regras (B1): 30000 para null, e de volta", async () => {
    const w = await cenaDono(a);
    await painel(
      w,
      "UPDATE public.regras_orcamento SET limite_dono_centavos = 30000 WHERE empresa_id = $1",
      [w.empresa],
    );
    const id = idDe(
      await aplicar(w, "mudar_desconto", [
        {
          alvo: "regras",
          antes: { limiteDonoCentavos: 30000 },
          depois: { limiteDonoCentavos: null },
        },
      ]),
    );
    expect((await regrasDe(w))?.limite_dono_centavos).toBeNull();
    await desfazer(w, id);
    expect((await regrasDe(w))?.limite_dono_centavos).toBe(30000);
  });

  it("MP-A3 regras (R7): mudar só o desconto não mexe no limite do dono; mudar só o limite não mexe no desconto", async () => {
    const w = await cenaDono(a);
    await painel(
      w,
      "UPDATE public.regras_orcamento SET desconto_maximo_pct = 10, limite_dono_centavos = 30000, validade_dias = 9 WHERE empresa_id = $1",
      [w.empresa],
    );
    const antes = await regrasDe(w);
    await aplicar(w, "mudar_desconto", [
      { alvo: "regras", antes: { descontoMaximoPct: 10 }, depois: { descontoMaximoPct: 15 } },
    ]);
    const depoisDoDesconto = await regrasDe(w);
    expect(depoisDoDesconto).toEqual({ ...antes, desconto_maximo_pct: 15 });
    await aplicar(w, "mudar_desconto", [
      {
        alvo: "regras",
        antes: { limiteDonoCentavos: 30000 },
        depois: { limiteDonoCentavos: 40000 },
      },
    ]);
    expect(await regrasDe(w)).toEqual({
      ...antes,
      desconto_maximo_pct: 15,
      limite_dono_centavos: 40000,
    });
  });

  it("MP-A2 (C4) a linha do desfazer inteira: tipo, itens invertidos, dinheiro e resumo exatos", async () => {
    const w = await mundoDono(a);
    const id = idDe(await aplicar(w, "mudar_preco", [precoItem(w.servico, 5000, 5500)]));
    const d = await desfazer(w, id);
    expect(d.ok).toBe(true);
    if (!d.ok) {
      throw new Error("desfazer recusado");
    }
    const linha = await mudancas.ler(w.empresa, d.mudancaId);
    expect(linha).toMatchObject({
      origem: "desfazer",
      tipo: "mudar_preco",
      dinheiro: true,
      resumo: "Desfazer: Corte: preço, de R$ 55,00 para R$ 50,00.",
      desfazId: id,
      itens: [precoItem(w.servico, 5500, 5000)],
    });
  });

  it("MP-A3 campo não citado preservado: só o preço muda no serviço com descrição, desconto e forma próprios", async () => {
    const w = await mundoDono(a);
    await painel(
      w,
      "UPDATE public.servicos SET descricao = 'Corte com tesoura', desconto_maximo_pct = 12, tipo_preco = 'a_partir_de' WHERE id = $1",
      [w.servico],
    );
    const antes = await servico(w, w.servico);
    await aplicar(w, "mudar_preco", [precoItem(w.servico, 5000, 5500)]);
    const depois = await servico(w, w.servico);
    expect(depois.preco_centavos).toBe(5500);
    expect({ ...depois, preco_centavos: 0 }).toEqual({ ...antes, preco_centavos: 0 });
  });

  it("MP-A3 campo não citado preservado: só o tom muda com informações e nome gravados", async () => {
    const w = await mundoDono(a);
    await painel(
      w,
      "INSERT INTO public.secretaria_config (empresa_id, nome_atendente, informacoes_negocio) VALUES ($1, 'Ana', 'Texto')",
      [w.empresa],
    );
    const antes = await secretariaDe(w);
    const item: ItemMudanca = {
      alvo: "secretaria",
      antes: { tom: "informal" },
      depois: { tom: "formal" },
    };
    await aplicar(w, "mudar_atendimento", [item]);
    const depois = await secretariaDe(w);
    expect(depois?.tom).toBe("formal");
    expect({ ...depois, tom: "", versao: 0 }).toEqual({ ...antes, tom: "", versao: 0 });
  });

  it("MP-A4 atual diferente do antes: ja_alterado, nada gravado", async () => {
    const w = await mundoDono(a);
    await painel(w, "UPDATE public.servicos SET preco_centavos = 6000 WHERE id = $1", [w.servico]);
    const r = await aplicar(w, "mudar_preco", [precoItem(w.servico, 5000, 5500)]);
    expect(r).toEqual({ ok: false, motivo: "ja_alterado" });
    expect(await precoDe(w, w.servico)).toBe(6000);
    expect(await contarMudancas(w)).toBe(0);
    expect(await contarAvisos(w)).toBe(0);
  });

  it("MP-A5 lista de 3 preços com o do meio divergente: nenhum muda", async () => {
    const w = await mundoDono(a);
    const escova = await semearServico(a, w.empresa, { nome: "Escova", precoCentavos: 5000 });
    const tintura = await semearServico(a, w.empresa, { nome: "Tintura", precoCentavos: 5000 });
    await painel(w, "UPDATE public.servicos SET preco_centavos = 6000 WHERE id = $1", [escova]);
    const itens = [
      precoItem(w.servico, 5000, 5500),
      precoItem(escova, 5000, 5500, "Escova"),
      precoItem(tintura, 5000, 5500, "Tintura"),
    ];
    expect(await aplicar(w, "mudar_preco", itens)).toEqual({ ok: false, motivo: "ja_alterado" });
    expect(await precoDe(w, w.servico)).toBe(5000);
    expect(await precoDe(w, escova)).toBe(6000);
    expect(await precoDe(w, tintura)).toBe(5000);
    expect(await contarMudancas(w)).toBe(0);
  });

  it("MP-A6 regras sem linha: antes 0 % e depois 15 % criam a linha; antes 10 % é ja_alterado e a linha continua sem existir", async () => {
    const w = await cenaDono(a);
    await painel(w, "DELETE FROM public.regras_orcamento WHERE empresa_id = $1", [w.empresa]);
    const ok = await aplicar(w, "mudar_desconto", [
      { alvo: "regras", antes: { descontoMaximoPct: 0 }, depois: { descontoMaximoPct: 15 } },
    ]);
    expect(ok.ok).toBe(true);
    expect(await regrasDe(w)).toEqual({
      desconto_maximo_pct: 15,
      limite_dono_centavos: null,
      validade_dias: 7,
    });
    await painel(w, "DELETE FROM public.regras_orcamento WHERE empresa_id = $1", [w.empresa]);
    const recusa = await aplicar(w, "mudar_desconto", [
      { alvo: "regras", antes: { descontoMaximoPct: 10 }, depois: { descontoMaximoPct: 15 } },
    ]);
    expect(recusa).toEqual({ ok: false, motivo: "ja_alterado" });
    expect(await regrasDe(w)).toBeNull();
  });

  it("MP-A7 secretaria sem linha: informal para formal cria a linha com versão 2", async () => {
    const w = await mundoDono(a);
    const item: ItemMudanca = {
      alvo: "secretaria",
      antes: { tom: "informal" },
      depois: { tom: "formal" },
    };
    expect((await aplicar(w, "mudar_atendimento", [item])).ok).toBe(true);
    expect(await secretariaDe(w)).toEqual({
      nome_atendente: null,
      tom: "formal",
      informar_precos: true,
      informacoes_negocio: null,
      versao: 2,
    });
  });

  it("MP-A8 secretaria na versão N, dois campos num item: N + 1, e o desfazer leva a N + 2", async () => {
    const w = await mundoDono(a);
    await aplicar(w, "mudar_atendimento", [
      { alvo: "secretaria", antes: { tom: "informal" }, depois: { tom: "formal" } },
    ]);
    expect((await secretariaDe(w))?.versao).toBe(2);
    const id = idDe(
      await aplicar(w, "mudar_atendimento", [
        {
          alvo: "secretaria",
          antes: { nomeAtendente: null, informarPrecos: true },
          depois: { nomeAtendente: "Ana", informarPrecos: false },
        },
      ]),
    );
    expect((await secretariaDe(w))?.versao).toBe(3);
    await desfazer(w, id);
    expect(await secretariaDe(w)).toMatchObject({
      nome_atendente: null,
      informar_precos: true,
      versao: 4,
    });
  });

  it("MP-A9 serviço novo com equipe de 1 profissional: serviço ativo, vínculo, sem descrição, dinheiro", async () => {
    const w = await mundoDono(a);
    const novo = randomUUID();
    const itens: ItemMudanca[] = [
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
        depois: [w.profissional],
        nomes: ["Ju"],
      },
    ];
    const id = idDe(await aplicar(w, "criar_servico", itens));
    expect(await servico(w, novo)).toMatchObject({
      nome: "Sobrancelha",
      duracao_min: 10,
      preco_centavos: 1500,
      tipo_preco: "fixo",
      ativo: true,
      descricao: null,
    });
    const vinculo = await consulta<{ n: number }>(
      w,
      "SELECT count(*)::int AS n FROM public.profissionais_servicos WHERE servico_id = $1",
      [novo],
    );
    expect(Number(vinculo[0]?.n)).toBe(1);
    const linha = await consulta<{ itens: unknown[]; dinheiro: boolean }>(
      w,
      "SELECT itens, dinheiro FROM public.mudancas_config WHERE id = $1",
      [id],
    );
    expect(linha[0]?.itens).toHaveLength(2);
    expect(linha[0]?.dinheiro).toBe(true);
  });

  it.each([
    ["igual", "Corte"],
    ["com outra caixa", "CORTE"],
  ])(
    "MP-A10 serviço novo com nome que já existe (%s): nome_repetido, nada gravado",
    async (_, nome) => {
      const w = await mundoDono(a);
      const novo = randomUUID();
      const r = await aplicar(w, "criar_servico", [
        {
          alvo: "servico",
          id: novo,
          nome,
          antes: null,
          depois: { nome, duracaoMin: 10, precoCentavos: 1500, tipoPreco: "fixo" },
        },
      ]);
      expect(r).toEqual({ ok: false, motivo: "nome_repetido" });
      expect(await contarMudancas(w)).toBe(0);
    },
  );

  it("MP-A10 serviço novo com o nome de um serviço desativado: nome_repetido", async () => {
    const w = await mundoDono(a);
    await semearServico(a, w.empresa, { nome: "Escova", ativo: false });
    const novo = randomUUID();
    const r = await aplicar(w, "criar_servico", [
      {
        alvo: "servico",
        id: novo,
        nome: "escova",
        antes: null,
        depois: { nome: "escova", duracaoMin: 10, precoCentavos: 1500, tipoPreco: "fixo" },
      },
    ]);
    expect(r).toEqual({ ok: false, motivo: "nome_repetido" });
    expect(await contarMudancas(w)).toBe(0);
  });

  it("MP-A11 conferências de referência: nome de outro serviço, id existente, equipe inexistente, serviço inexistente e de outra empresa", async () => {
    const w = await mundoDono(a);
    const b = await mundoDono(a);
    const escova = await semearServico(a, w.empresa, { nome: "Escova" });
    const renomear: ItemMudanca = {
      alvo: "servico",
      id: escova,
      nome: "Escova",
      antes: { nome: "Escova" },
      depois: { nome: "Corte" },
    };
    expect(await aplicar(w, "mudar_servico", [renomear])).toEqual({
      ok: false,
      motivo: "nome_repetido",
    });
    const criar = (id: string, equipe: string): ItemMudanca[] => [
      {
        alvo: "servico",
        id,
        nome: "Sobrancelha",
        antes: null,
        depois: { nome: "Sobrancelha", duracaoMin: 10, precoCentavos: 1500, tipoPreco: "fixo" },
      },
      {
        alvo: "servico_equipe",
        id,
        nome: "Sobrancelha",
        antes: [],
        depois: [equipe],
        nomes: ["X"],
      },
    ];
    expect(await aplicar(w, "criar_servico", criar(w.servico, w.profissional))).toEqual({
      ok: false,
      motivo: "ja_alterado",
    });
    expect(await aplicar(w, "criar_servico", criar(randomUUID(), randomUUID()))).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
    expect(await aplicar(w, "mudar_preco", [precoItem(randomUUID(), 5000, 5500)])).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
    expect(await aplicar(w, "mudar_preco", [precoItem(b.servico, 5000, 5500)])).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
    expect(await precoDe(b, b.servico)).toBe(5000);
    expect(await contarMudancas(w)).toBe(0);
  });

  it("MP-A12 horário: só o sábado muda, os outros dias mantêm os mesmos ids", async () => {
    const w = await mundoDono(a);
    const outrosDias = (): Promise<Linha[]> =>
      consulta(
        w,
        `SELECT id, dia_semana, to_char(inicio, 'HH24:MI') AS inicio, to_char(fim, 'HH24:MI') AS fim
           FROM public.horarios_funcionamento WHERE dia_semana <> 6 ORDER BY dia_semana, inicio`,
      );
    const antes = await outrosDias();
    const id = idDe(
      await aplicar(w, "mudar_horario", [
        {
          alvo: "horario",
          dia: 6,
          antes: [
            { inicio: "09:00", fim: "12:00" },
            { inicio: "13:00", fim: "18:00" },
          ],
          depois: [{ inicio: "09:00", fim: "14:00" }],
        },
      ]),
    );
    expect(await outrosDias()).toEqual(antes);
    await desfazer(w, id);
    const sabado = await consulta<Linha>(
      w,
      `SELECT to_char(inicio, 'HH24:MI') AS inicio, to_char(fim, 'HH24:MI') AS fim
         FROM public.horarios_funcionamento WHERE dia_semana = 6 ORDER BY inicio`,
    );
    expect(sabado).toEqual([
      { inicio: "09:00", fim: "12:00" },
      { inicio: "13:00", fim: "18:00" },
    ]);
  });

  it("MP-A13 horário com sobreposição: dado_invalido, sem tocar no banco", async () => {
    const w = await mundoDono(a);
    const r = await aplicar(w, "mudar_horario", [
      {
        alvo: "horario",
        dia: 6,
        antes: [
          { inicio: "09:00", fim: "12:00" },
          { inicio: "13:00", fim: "18:00" },
        ],
        depois: [
          { inicio: "09:00", fim: "12:00" },
          { inicio: "11:00", fim: "13:00" },
        ],
      },
    ]);
    expect(r).toEqual({ ok: false, motivo: "dado_invalido" });
    expect(await contarMudancas(w)).toBe(0);
  });

  it("MP-A14 avisos: 1 linha pendente por dono ativo (2), não por inativo nem funcionário", async () => {
    const w = await mundoDono(a);
    await semearConta(a, w.empresa);
    await semearConta(a, w.empresa, { ativo: false });
    await semearConta(a, w.empresa, { papel: "funcionario" });
    const r = await aplicar(w, "mudar_preco", [precoItem(w.servico, 5000, 5500)]);
    expect(r).toMatchObject({ ok: true, avisos: 2 });
    const id = idDe(r);
    const avisos = await consulta<{ conta_id: string; estado: string; tentativas: number }>(
      w,
      "SELECT conta_id, estado, tentativas FROM public.avisos_email WHERE mudanca_id = $1",
      [id],
    );
    expect(avisos).toHaveLength(2);
    expect(avisos.every((x) => x.estado === "pendente" && x.tentativas === 0)).toBe(true);
  });

  describe("MP-A15 avisos por tipo de item", () => {
    const casos: Array<{
      nome: string;
      tipo: TipoMudanca;
      itens: (w: CenaDono) => ItemMudanca[];
      preparo?: (w: CenaDono) => Promise<void>;
      dinheiro: boolean;
    }> = [
      {
        nome: "desativar",
        tipo: "mudar_servico",
        itens: (w) => [
          {
            alvo: "servico",
            id: w.servico,
            nome: "Corte",
            antes: { ativo: true },
            depois: { ativo: false },
          },
        ],
        dinheiro: false,
      },
      {
        nome: "renomear",
        tipo: "mudar_servico",
        itens: (w) => [
          {
            alvo: "servico",
            id: w.servico,
            nome: "Corte",
            antes: { nome: "Corte" },
            depois: { nome: "Cabelo" },
          },
        ],
        dinheiro: false,
      },
      {
        nome: "duração",
        tipo: "mudar_servico",
        itens: (w) => [
          {
            alvo: "servico",
            id: w.servico,
            nome: "Corte",
            antes: { duracaoMin: 30 },
            depois: { duracaoMin: 40 },
          },
        ],
        dinheiro: false,
      },
      {
        nome: "horário",
        tipo: "mudar_horario",
        itens: () => [
          {
            alvo: "horario",
            dia: 1,
            antes: [
              { inicio: "09:00", fim: "12:00" },
              { inicio: "13:00", fim: "18:00" },
            ],
            depois: [{ inicio: "09:00", fim: "17:00" }],
          },
        ],
        dinheiro: false,
      },
      {
        nome: "textos",
        tipo: "mudar_informacao",
        itens: () => [
          {
            alvo: "secretaria",
            antes: { informacoesNegocio: null },
            depois: { informacoesNegocio: "Oi" },
          },
        ],
        dinheiro: false,
      },
      {
        nome: "endereço",
        tipo: "mudar_atendimento",
        itens: () => [
          { alvo: "empresa", antes: { endereco: null }, depois: { endereco: "Rua A" } },
        ],
        dinheiro: false,
      },
      {
        nome: "preço",
        tipo: "mudar_preco",
        itens: (w) => [precoItem(w.servico, 5000, 5500)],
        dinheiro: true,
      },
      {
        nome: "forma de cobrança",
        tipo: "mudar_preco",
        itens: (w) => [
          {
            alvo: "servico",
            id: w.servico,
            nome: "Corte",
            antes: { tipoPreco: "fixo" },
            depois: { tipoPreco: "a_partir_de" },
          },
        ],
        dinheiro: true,
      },
      {
        nome: "serviço criado",
        tipo: "criar_servico",
        itens: () => [
          {
            alvo: "servico",
            id: randomUUID(),
            nome: "Barba",
            antes: null,
            depois: { nome: "Barba", duracaoMin: 15, precoCentavos: 2000, tipoPreco: "fixo" },
          },
        ],
        dinheiro: true,
      },
      {
        nome: "desconto do serviço",
        tipo: "mudar_desconto",
        itens: (w) => [
          {
            alvo: "servico",
            id: w.servico,
            nome: "Corte",
            antes: { descontoMaximoPct: null },
            depois: { descontoMaximoPct: 5 },
          },
        ],
        dinheiro: true,
      },
      {
        nome: "reativação",
        tipo: "mudar_servico",
        itens: (w) => [
          {
            alvo: "servico",
            id: w.servico,
            nome: "Corte",
            antes: { ativo: false },
            depois: { ativo: true },
          },
        ],
        preparo: (w) =>
          painel(w, "UPDATE public.servicos SET ativo = false WHERE id = $1", [w.servico]),
        dinheiro: true,
      },
      {
        nome: "desconto das regras",
        tipo: "mudar_desconto",
        itens: () => [
          { alvo: "regras", antes: { descontoMaximoPct: 10 }, depois: { descontoMaximoPct: 12 } },
        ],
        dinheiro: true,
      },
      {
        nome: "limite do dono das regras (sozinho) avisa",
        tipo: "mudar_desconto",
        itens: () => [
          {
            alvo: "regras",
            antes: { limiteDonoCentavos: 30000 },
            depois: { limiteDonoCentavos: 40000 },
          },
        ],
        dinheiro: true,
      },
    ];

    it.each(casos)("$nome: dinheiro = $dinheiro", async ({ tipo, itens, preparo, dinheiro }) => {
      const w = await cenaDono(a);
      await semearConta(a, w.empresa);
      if (preparo) {
        await preparo(w);
      }
      const avisosAntes = await contarAvisos(w);
      const r = await aplicar(w, tipo, itens(w));
      if (!r.ok) {
        throw new Error(`aplicar recusado: ${r.motivo}`);
      }
      const linha = await consulta<{ dinheiro: boolean }>(
        w,
        "SELECT dinheiro FROM public.mudancas_config WHERE id = $1",
        [r.mudancaId],
      );
      expect(linha[0]?.dinheiro).toBe(dinheiro);
      expect(r.avisos).toBe(dinheiro ? 2 : 0);
      expect((await contarAvisos(w)) - avisosAntes).toBe(dinheiro ? 2 : 0);
    });
  });

  it("MP-A16 empresa sem dono ativo (administrador atuando): grava, autor 'Axiordos', 0 avisos", async () => {
    const w = await mundoDono(a);
    const conversa = (await abrirConversaDono(w)).id;
    await a.dono.query("UPDATE plataforma.contas SET ativo = false WHERE id = $1", [w.conta]);
    const admin = await semearConta(a, w.empresa, { papel: "admin_axiordos" });
    const acao = await acaoDe(w, "mudar_preco", admin, conversa);
    const r = await aplicarNa(
      w,
      acao,
      "mudar_preco",
      [precoItem(w.servico, 5000, 5500)],
      RESUMO,
      admin,
    );
    expect(r).toMatchObject({ ok: true, avisos: 0 });
    const linha = await consulta<{ autor_nome: string }>(
      w,
      "SELECT autor_nome FROM public.mudancas_config WHERE acao_id = $1",
      [acao],
    );
    expect(linha[0]?.autor_nome).toBe("Axiordos");
    expect(await contarAvisos(w)).toBe(0);
  });

  it("MP-A17 autor dono: autor_nome é o nome da conta; mudar o nome depois não muda a linha", async () => {
    const w = await mundoDono(a);
    await a.dono.query("UPDATE plataforma.contas SET nome = 'Ju Silva' WHERE id = $1", [w.conta]);
    const id = idDe(await aplicar(w, "mudar_preco", [precoItem(w.servico, 5000, 5500)]));
    await a.dono.query("UPDATE plataforma.contas SET nome = 'Outro Nome' WHERE id = $1", [w.conta]);
    const linha = await consulta<{ autor_nome: string }>(
      w,
      "SELECT autor_nome FROM public.mudancas_config WHERE id = $1",
      [id],
    );
    expect(linha[0]?.autor_nome).toBe("Ju Silva");
  });

  it("MP-A18 agendamento e orçamento que já existiam mantêm o preço de antes", async () => {
    const w = await cenaDono(a);
    const agendamento = await inserirAgendamento(a, {
      empresa: w.empresa,
      profissional: w.profissional,
      servico: w.servico,
      inicio: sp(diaDeHoje(3), "10:00"),
      fim: sp(diaDeHoje(3), "10:30"),
      preco: 5000,
    });
    const orcamento = await semearPedido(a, w.empresa, w.conv, {
      servicoId: w.servico,
      precoTabela: 5000,
    });
    await aplicar(w, "mudar_preco", [precoItem(w.servico, 5000, 5500)]);
    const ag = await consulta<{ preco_centavos: number }>(
      w,
      "SELECT preco_centavos FROM public.agendamentos WHERE id = $1",
      [agendamento],
    );
    const orc = await consulta<{ preco_tabela_centavos: number }>(
      w,
      "SELECT preco_tabela_centavos FROM public.orcamentos WHERE id = $1",
      [orcamento],
    );
    expect(ag[0]?.preco_centavos).toBe(5000);
    expect(orc[0]?.preco_tabela_centavos).toBe(5000);
  });

  it("MP-A19 falha forçada no aviso: a transação cai, preço 5000, 0 mudanças, 0 avisos", async () => {
    const w = await mundoDono(a);
    const acao = await acaoDe(w, "mudar_preco");
    const comFalha = (t: Transacao): Transacao => ({
      query: <L extends Linha = Linha>(texto: string, valores?: readonly unknown[]) => {
        if (texto.includes("INSERT INTO public.avisos_email")) {
          throw new Error("falha forçada");
        }
        return t.query<L>(texto, valores);
      },
    });
    await expect(
      comCanalDeAuditoria("modo_dono", () =>
        a.comEmpresa(
          w.empresa,
          (tx) =>
            mudancas.aplicar(comFalha(tx), {
              empresaId: w.empresa,
              contaId: w.conta,
              acaoId: acao,
              tipo: "mudar_preco",
              itens: [precoItem(w.servico, 5000, 5500)],
              resumo: RESUMO,
            }),
          { atorId: w.conta },
        ),
      ),
    ).rejects.toThrow("falha forçada");
    expect(await precoDe(w, w.servico)).toBe(5000);
    expect(await contarMudancas(w)).toBe(0);
    expect(await contarAvisos(w)).toBe(0);
  });

  describe("MP-A20 auditoria com canal", () => {
    const casos: Array<[string, TipoMudanca, (w: CenaDono) => ItemMudanca[]]> = [
      ["servicos", "mudar_preco", (w) => [precoItem(w.servico, 5000, 5500)]],
      [
        "regras_orcamento",
        "mudar_desconto",
        () => [
          { alvo: "regras", antes: { descontoMaximoPct: 10 }, depois: { descontoMaximoPct: 15 } },
        ],
      ],
      [
        "secretaria_config",
        "mudar_atendimento",
        () => [{ alvo: "secretaria", antes: { tom: "informal" }, depois: { tom: "formal" } }],
      ],
      [
        "horarios_funcionamento",
        "mudar_horario",
        () => [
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
      ],
      [
        "empresas",
        "mudar_atendimento",
        () => [{ alvo: "empresa", antes: { endereco: null }, depois: { endereco: "Rua B" } }],
      ],
    ];

    it.each(casos)(
      "%s (%s): canal modo_dono com o ator, e o desfazer sem canal",
      async (tabela, tipo, itens) => {
        const w = await cenaDono(a);
        const antes = (await auditoriaComCanal(a, w.empresa, tabela)).length;
        const id = idDe(await aplicar(w, tipo, itens(w)));
        // Só as linhas novas desta operação (sem filtrar por canal antes de conferir).
        const novas = (await auditoriaComCanal(a, w.empresa, tabela)).slice(antes);
        expect(novas.length).toBeGreaterThan(0);
        expect(novas.every((l) => l.canal === "modo_dono" && l.ator_id === w.conta)).toBe(true);
        const antesDoDesfazer = (await auditoriaComCanal(a, w.empresa, tabela)).length;
        await desfazer(w, id);
        const desfeitas = (await auditoriaComCanal(a, w.empresa, tabela)).slice(antesDoDesfazer);
        expect(desfeitas.length).toBeGreaterThan(0);
        expect(desfeitas.every((l) => l.canal === null && l.ator_id === w.conta)).toBe(true);
      },
    );

    it("MP-A20 serviço novo: a linha de servicos é do modo_dono", async () => {
      const w = await mundoDono(a);
      const novo = randomUUID();
      await aplicar(w, "criar_servico", [
        {
          alvo: "servico",
          id: novo,
          nome: "Barba",
          antes: null,
          depois: { nome: "Barba", duracaoMin: 15, precoCentavos: 2000, tipoPreco: "fixo" },
        },
      ]);
      const linhas = await auditoriaComCanal(a, w.empresa, "servicos");
      const deNovo = linhas.filter((l) => l.registro_id === novo);
      expect(deNovo.length).toBeGreaterThan(0);
      expect(deNovo.every((l) => l.canal === "modo_dono" && l.ator_id === w.conta)).toBe(true);
    });
  });

  it("MP-A21 aplicar fora do canal: erro do gatilho (23514), nada gravado, nem o preço", async () => {
    const w = await mundoDono(a);
    const acao = await acaoDe(w, "mudar_preco");
    const e = await erroDe(
      a.comEmpresa(
        w.empresa,
        (tx) =>
          mudancas.aplicar(tx, {
            empresaId: w.empresa,
            contaId: w.conta,
            acaoId: acao,
            tipo: "mudar_preco",
            itens: [precoItem(w.servico, 5000, 5500)],
            resumo: RESUMO,
          }),
        { atorId: w.conta },
      ),
    );
    expect(e.code).toBe("23514");
    expect(await precoDe(w, w.servico)).toBe(5000);
    expect(await contarMudancas(w)).toBe(0);
  });

  it("MP-A22 entradas inválidas: dado_invalido, nada gravado", async () => {
    const w = await mundoDono(a);
    const acao = await acaoDe(w, "mudar_preco");
    const ok = precoItem(w.servico, 5000, 5500);
    expect(await aplicarNa(w, acao, "mudar_preco", [])).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(await aplicarNa(w, acao, "mudar_preco", [ok, ok])).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(
      await aplicarNa(w, acao, "mudar_preco", [
        { alvo: "horario", dia: 1, antes: [], depois: [{ inicio: "09:00", fim: "10:00" }] },
      ]),
    ).toEqual({ ok: false, motivo: "dado_invalido" });
    expect(await aplicarNa(w, "nao-e-uuid", "mudar_preco", [ok])).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(await aplicarNa(w, acao, "mudar_preco", [ok], "")).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(await precoDe(w, w.servico)).toBe(5000);
    expect(await contarMudancas(w)).toBe(0);
  });

  it("MP-A23 isolamento: aplicar no contexto de B com serviço de A é nao_encontrado", async () => {
    const a1 = await mundoDono(a);
    const b1 = await mundoDono(a);
    const r = await aplicar(b1, "mudar_preco", [precoItem(a1.servico, 5000, 5500)]);
    expect(r).toEqual({ ok: false, motivo: "nao_encontrado" });
    expect(await precoDe(a1, a1.servico)).toBe(5000);
  });
});

describe("MP-A25 (C2, D15) preço zero: aplicar recusa o que deixa serviço a R$ 0,00 com outra forma", () => {
  /** O Corte passa a `sob_orcamento` a R$ 0,00 (o que a criação por mensagem aceita). */
  async function corteSobOrcamento(w: MundoDono): Promise<void> {
    await painel(
      w,
      "UPDATE public.servicos SET preco_centavos = 0, tipo_preco = 'sob_orcamento' WHERE id = $1",
      [w.servico],
    );
  }

  it.each(["fixo", "a_partir_de"])(
    "trocar só a forma para %s deixaria R$ 0,00: dado_invalido, nada gravado",
    async (tipo) => {
      const w = await mundoDono(a);
      await corteSobOrcamento(w);
      const r = await aplicar(w, "mudar_preco", [
        {
          alvo: "servico",
          id: w.servico,
          nome: "Corte",
          antes: { tipoPreco: "sob_orcamento" },
          depois: { tipoPreco: tipo as "fixo" },
        },
      ]);
      expect(r).toEqual({ ok: false, motivo: "dado_invalido" });
      const linha = await servico(w, w.servico);
      expect(linha.tipo_preco).toBe("sob_orcamento");
      expect(linha.preco_centavos).toBe(0);
      expect(await contarMudancas(w)).toBe(0);
    },
  );

  it.each(["fixo", "a_partir_de"])(
    "a mesma troca para %s com preço 5500 no mesmo item passa, e o desfazer volta a R$ 0,00 sob orçamento",
    async (tipo) => {
      const w = await mundoDono(a);
      await corteSobOrcamento(w);
      const id = idDe(
        await aplicar(w, "mudar_preco", [
          {
            alvo: "servico",
            id: w.servico,
            nome: "Corte",
            antes: { precoCentavos: 0, tipoPreco: "sob_orcamento" },
            depois: { precoCentavos: 5500, tipoPreco: tipo as "fixo" },
          },
        ]),
      );
      expect(await precoDe(w, w.servico)).toBe(5500);
      expect(await desfazer(w, id)).toEqual({ ok: true, mudancaId: expect.any(String) });
      const linha = await servico(w, w.servico);
      expect(linha.preco_centavos).toBe(0);
      expect(linha.tipo_preco).toBe("sob_orcamento");
    },
  );

  it("um item que não muda a forma nem o preço não existe: dado_invalido antes da regra do R$ 0,00", async () => {
    const w = await mundoDono(a);
    await corteSobOrcamento(w);
    const r = await aplicar(w, "mudar_preco", [
      {
        alvo: "servico",
        id: w.servico,
        nome: "Corte",
        antes: { tipoPreco: "sob_orcamento" },
        depois: { tipoPreco: "sob_orcamento" },
      },
    ]);
    // Um item que não muda nada não existe (lerItens): a recusa vem antes da regra.
    expect(r).toEqual({ ok: false, motivo: "dado_invalido" });
  });
  it("o item que não mexe em preço nem em forma passa, mesmo com preço 0 fixo no banco (D15 só olha o que o item muda)", async () => {
    const w = await mundoDono(a);
    await painel(
      w,
      "UPDATE public.servicos SET preco_centavos = 0, tipo_preco = 'fixo' WHERE id = $1",
      [w.servico],
    );
    const r = await aplicar(w, "mudar_servico", [
      {
        alvo: "servico",
        id: w.servico,
        nome: "Corte",
        antes: { nome: "Corte" },
        depois: { nome: "Corte masculino" },
      } as ItemMudanca,
    ]);
    expect(r.ok).toBe(true);
    expect((await servico(w, w.servico)).preco_centavos).toBe(0);
  });

  it("D20 (mesma regra no aplicar): divergência tem precedência sobre o R$ 0,00 que a troca deixaria; nada gravado", async () => {
    const w = await mundoDono(a);
    await corteSobOrcamento(w);
    const mechas = await semearServico(a, w.empresa, { nome: "Mechas", precoCentavos: 4000 });
    const r = await aplicar(w, "mudar_preco", [
      {
        alvo: "servico",
        id: mechas,
        nome: "Mechas",
        antes: { precoCentavos: 3000 },
        depois: { precoCentavos: 3500 },
      },
      {
        alvo: "servico",
        id: w.servico,
        nome: "Corte",
        antes: { tipoPreco: "sob_orcamento" },
        depois: { tipoPreco: "fixo" },
      },
    ]);
    expect(r).toEqual({ ok: false, motivo: "ja_alterado" });
    expect((await servico(w, mechas)).preco_centavos).toBe(4000);
    expect((await servico(w, w.servico)).tipo_preco).toBe("sob_orcamento");
    expect(await contarMudancas(w)).toBe(0);
  });
});

describe("MP-U: desfazer", () => {
  it("MP-U1 desfazer duas vezes: a segunda é ja_desfeita, 2 linhas no histórico", async () => {
    const w = await mundoDono(a);
    const id = idDe(await aplicar(w, "mudar_preco", [precoItem(w.servico, 5000, 5500)]));
    await desfazer(w, id);
    expect(await desfazer(w, id)).toEqual({ ok: false, motivo: "ja_desfeita" });
    expect(await contarMudancas(w)).toBe(2);
  });

  it("MP-U2 desfazer um desfazer: nao_e_mudanca", async () => {
    const w = await mundoDono(a);
    const id = idDe(await aplicar(w, "mudar_preco", [precoItem(w.servico, 5000, 5500)]));
    const d = await desfazer(w, id);
    if (!d.ok) {
      throw new Error("desfazer devia funcionar");
    }
    expect(await desfazer(w, d.mudancaId)).toEqual({ ok: false, motivo: "nao_e_mudanca" });
  });

  it("MP-U3 mudança no painel depois: ja_alterado com a linha do que divergiu, preço continua 6000", async () => {
    const w = await mundoDono(a);
    const id = idDe(await aplicar(w, "mudar_preco", [precoItem(w.servico, 5000, 5500)]));
    await painel(w, "UPDATE public.servicos SET preco_centavos = 6000 WHERE id = $1", [w.servico]);
    expect(await desfazer(w, id)).toEqual({
      ok: false,
      motivo: "ja_alterado",
      atual: [{ rotulo: "Corte: preço", antes: "R$ 55,00", depois: "R$ 60,00" }],
    });
    expect(await precoDe(w, w.servico)).toBe(6000);
  });

  it("MP-U3 (C4) divergência de regras, secretaria, horário e endereço: a linha 'atual' sai exata", async () => {
    const w = await cenaDono(a);
    // Regras: 10 para 15 por mensagem; o painel põe 20.
    const idRegras = idDe(
      await aplicar(w, "mudar_desconto", [
        { alvo: "regras", antes: { descontoMaximoPct: 10 }, depois: { descontoMaximoPct: 15 } },
      ]),
    );
    await painel(
      w,
      "UPDATE public.regras_orcamento SET desconto_maximo_pct = 20 WHERE empresa_id = $1",
      [w.empresa],
    );
    expect(await desfazer(w, idRegras)).toEqual({
      ok: false,
      motivo: "ja_alterado",
      atual: [{ rotulo: "Desconto máximo da empresa", antes: "15 %", depois: "20 %" }],
    });
    // Secretaria: informal para formal; o painel põe informal de volta depois de um formal (o tom).
    const idTom = idDe(
      await aplicar(w, "mudar_atendimento", [
        { alvo: "secretaria", antes: { tom: "informal" }, depois: { tom: "formal" } },
      ]),
    );
    await painel(w, "UPDATE public.secretaria_config SET tom = 'informal' WHERE empresa_id = $1", [
      w.empresa,
    ]);
    expect(await desfazer(w, idTom)).toEqual({
      ok: false,
      motivo: "ja_alterado",
      atual: [{ rotulo: "Tom", antes: "formal", depois: "informal" }],
    });
    // Horário de sábado: a mensagem deixou 09:00 às 14:00; o painel pôs 09:00 às 12:00.
    const idSabado = idDe(
      await aplicar(w, "mudar_horario", [
        {
          alvo: "horario",
          dia: 6,
          antes: [
            { inicio: "09:00", fim: "12:00" },
            { inicio: "13:00", fim: "18:00" },
          ],
          depois: [{ inicio: "09:00", fim: "14:00" }],
        },
      ]),
    );
    await painel(
      w,
      "DELETE FROM public.horarios_funcionamento WHERE empresa_id = $1 AND dia_semana = 6",
      [w.empresa],
    );
    await painel(
      w,
      "INSERT INTO public.horarios_funcionamento (empresa_id, dia_semana, inicio, fim) VALUES ($1, 6, '09:00', '12:00')",
      [w.empresa],
    );
    expect(await desfazer(w, idSabado)).toEqual({
      ok: false,
      motivo: "ja_alterado",
      atual: [{ rotulo: "Sábado", antes: "09:00 às 14:00", depois: "09:00 às 12:00" }],
    });
    // Endereço: a mensagem pôs "Rua B"; o painel pôs "Rua C".
    const idEndereco = idDe(
      await aplicar(w, "mudar_atendimento", [
        { alvo: "empresa", antes: { endereco: null }, depois: { endereco: "Rua B" } },
      ]),
    );
    await painel(w, "UPDATE public.empresas SET endereco = 'Rua C' WHERE id = $1", [w.empresa]);
    expect(await desfazer(w, idEndereco)).toEqual({
      ok: false,
      motivo: "ja_alterado",
      atual: [{ rotulo: "Endereço", antes: "Rua B", depois: "Rua C" }],
    });
  });

  it("MP-U4 mudança de 3 preços, um mudou depois: ja_alterado só com a linha dele, nenhum voltou", async () => {
    const w = await mundoDono(a);
    const escova = await semearServico(a, w.empresa, { nome: "Escova", precoCentavos: 5000 });
    const tintura = await semearServico(a, w.empresa, { nome: "Tintura", precoCentavos: 5000 });
    const id = idDe(
      await aplicar(w, "mudar_preco", [
        precoItem(w.servico, 5000, 5500),
        precoItem(escova, 5000, 5500, "Escova"),
        precoItem(tintura, 5000, 5500, "Tintura"),
      ]),
    );
    await painel(w, "UPDATE public.servicos SET preco_centavos = 6000 WHERE id = $1", [escova]);
    expect(await desfazer(w, id)).toEqual({
      ok: false,
      motivo: "ja_alterado",
      atual: [{ rotulo: "Escova: preço", antes: "R$ 55,00", depois: "R$ 60,00" }],
    });
    expect(await precoDe(w, w.servico)).toBe(5500);
    expect(await precoDe(w, tintura)).toBe(5500);
  });

  it("MP-U5 serviço criado e desfeito: ativo false, vínculo mantido, linha não apagada, histórico com a situação", async () => {
    const w = await mundoDono(a);
    const novo = randomUUID();
    const id = idDe(
      await aplicar(w, "criar_servico", [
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
          depois: [w.profissional],
          nomes: ["Ju"],
        },
      ]),
    );
    const d = await desfazer(w, id);
    expect(d.ok).toBe(true);
    expect((await servico(w, novo)).ativo).toBe(false);
    const vinculo = await consulta<{ n: number }>(
      w,
      "SELECT count(*)::int AS n FROM public.profissionais_servicos WHERE servico_id = $1",
      [novo],
    );
    expect(Number(vinculo[0]?.n)).toBe(1);
    const detalhe = await mudancas.ler(w.empresa, d.ok ? d.mudancaId : "");
    expect(detalhe?.linhas).toEqual([
      { rotulo: "Sobrancelha: situação", antes: "ativo", depois: "desativado" },
    ]);
  });

  it("MP-U6 serviço criado, editado no painel (preço e nome) e desfeito: desativa e preserva as edições", async () => {
    const w = await mundoDono(a);
    const novo = randomUUID();
    const id = idDe(
      await aplicar(w, "criar_servico", [
        {
          alvo: "servico",
          id: novo,
          nome: "Sobrancelha",
          antes: null,
          depois: { nome: "Sobrancelha", duracaoMin: 10, precoCentavos: 1500, tipoPreco: "fixo" },
        },
      ]),
    );
    await painel(
      w,
      "UPDATE public.servicos SET preco_centavos = 2000, nome = 'Sobrancelha completa' WHERE id = $1",
      [novo],
    );
    expect((await desfazer(w, id)).ok).toBe(true);
    expect(await servico(w, novo)).toMatchObject({
      ativo: false,
      preco_centavos: 2000,
      nome: "Sobrancelha completa",
    });
  });

  it("MP-U7 serviço criado, desativado no painel e então desfeito: ja_alterado com a linha da situação", async () => {
    const w = await mundoDono(a);
    const novo = randomUUID();
    const id = idDe(
      await aplicar(w, "criar_servico", [
        {
          alvo: "servico",
          id: novo,
          nome: "Sobrancelha",
          antes: null,
          depois: { nome: "Sobrancelha", duracaoMin: 10, precoCentavos: 1500, tipoPreco: "fixo" },
        },
      ]),
    );
    await painel(w, "UPDATE public.servicos SET ativo = false WHERE id = $1", [novo]);
    expect(await desfazer(w, id)).toEqual({
      ok: false,
      motivo: "ja_alterado",
      atual: [{ rotulo: "Sobrancelha: situação", antes: "ativo", depois: "desativado" }],
    });
  });

  it("MP-U8 nome repetido no desfazer: nome_repetido, nada muda, 1 linha no histórico", async () => {
    const w = await mundoDono(a);
    const id = idDe(
      await aplicar(w, "mudar_servico", [
        {
          alvo: "servico",
          id: w.servico,
          nome: "Corte",
          antes: { nome: "Corte" },
          depois: { nome: "Corte masculino" },
        },
      ]),
    );
    await semearServico(a, w.empresa, { nome: "Corte" });
    expect(await desfazer(w, id)).toEqual({ ok: false, motivo: "nome_repetido" });
    expect((await servico(w, w.servico)).nome).toBe("Corte masculino");
    expect(await contarMudancas(w)).toBe(1);
  });

  it("MP-U9 desfazer de mudança de dinheiro não grava aviso novo", async () => {
    const w = await mundoDono(a);
    await semearConta(a, w.empresa);
    const id = idDe(await aplicar(w, "mudar_preco", [precoItem(w.servico, 5000, 5500)]));
    const antes = await contarAvisos(w);
    await desfazer(w, id);
    expect(await contarAvisos(w)).toBe(antes);
  });

  it("MP-U10 desfazer por outra conta: grava com a conta e o nome de quem desfez", async () => {
    const w = await mundoDono(a);
    const outra = await semearConta(a, w.empresa);
    await a.dono.query("UPDATE plataforma.contas SET nome = 'Bia Outra' WHERE id = $1", [outra]);
    const id = idDe(await aplicar(w, "mudar_preco", [precoItem(w.servico, 5000, 5500)]));
    const d = await desfazer(w, id, outra);
    expect(d.ok).toBe(true);
    const linha = await consulta<{ conta_id: string; autor_nome: string }>(
      w,
      "SELECT conta_id, autor_nome FROM public.mudancas_config WHERE origem = 'desfazer'",
    );
    expect(linha[0]).toEqual({ conta_id: outra, autor_nome: "Bia Outra" });
  });

  it("MP-U11 id torto, id inexistente e mudança de outra empresa: nao_encontrado", async () => {
    const w = await mundoDono(a);
    const b = await mundoDono(a);
    const doB = idDe(await aplicar(b, "mudar_preco", [precoItem(b.servico, 5000, 5500)]));
    expect(await desfazer(w, "nao-e-uuid")).toEqual({ ok: false, motivo: "nao_encontrado" });
    expect(await desfazer(w, randomUUID())).toEqual({ ok: false, motivo: "nao_encontrado" });
    expect(await desfazer(w, doB)).toEqual({ ok: false, motivo: "nao_encontrado" });
  });

  it("MP-U12 desfazer de regras e de secretaria cuja linha nasceu na mudança: valores no padrão, linha fica", async () => {
    const w = await cenaDono(a);
    await painel(w, "DELETE FROM public.regras_orcamento WHERE empresa_id = $1", [w.empresa]);
    const idRegras = idDe(
      await aplicar(w, "mudar_desconto", [
        { alvo: "regras", antes: { descontoMaximoPct: 0 }, depois: { descontoMaximoPct: 15 } },
      ]),
    );
    await desfazer(w, idRegras);
    expect(await regrasDe(w)).toMatchObject({ desconto_maximo_pct: 0 });
    const idSecretaria = idDe(
      await aplicar(w, "mudar_atendimento", [
        { alvo: "secretaria", antes: { tom: "informal" }, depois: { tom: "formal" } },
      ]),
    );
    await desfazer(w, idSecretaria);
    expect(await secretariaDe(w)).toMatchObject({ tom: "informal" });
  });

  it("MP-U12 (B1) desfazer do limite do dono que nasceu na mudança: volta a sem limite; a linha fica", async () => {
    const w = await cenaDono(a);
    await painel(w, "DELETE FROM public.regras_orcamento WHERE empresa_id = $1", [w.empresa]);
    const id = idDe(
      await aplicar(w, "mudar_desconto", [
        {
          alvo: "regras",
          antes: { limiteDonoCentavos: null },
          depois: { limiteDonoCentavos: 30000 },
        },
      ]),
    );
    expect(await regrasDe(w)).toMatchObject({
      limite_dono_centavos: 30000,
      desconto_maximo_pct: 0,
    });
    await desfazer(w, id);
    expect(await regrasDe(w)).toMatchObject({ limite_dono_centavos: null, desconto_maximo_pct: 0 });
  });

  it("MP-U13 (D20) serviço fixo a R$ 0 no banco: 0 para 5500 e desfazer dá preco_zerado; o preço continua 5500, 1 linha no histórico", async () => {
    const w = await mundoDono(a);
    await painel(w, "UPDATE public.servicos SET preco_centavos = 0 WHERE id = $1", [w.servico]);
    const id = idDe(await aplicar(w, "mudar_preco", [precoItem(w.servico, 0, 5500)]));
    expect(await precoDe(w, w.servico)).toBe(5500);
    expect(await desfazer(w, id)).toEqual({ ok: false, motivo: "preco_zerado" });
    expect(await precoDe(w, w.servico)).toBe(5500);
    expect((await servico(w, w.servico)).tipo_preco).toBe("fixo");
    const pagina = await mudancas.listar(w.empresa);
    expect(pagina.mudancas).toHaveLength(1);
  });

  it("MP-U13 (D20, irmão) serviço sob orçamento a R$ 0 no banco: 0 para 5500 e desfazer dá ok, preço 0, listar devolve as 2 linhas", async () => {
    const w = await mundoDono(a);
    await painel(
      w,
      "UPDATE public.servicos SET preco_centavos = 0, tipo_preco = 'sob_orcamento' WHERE id = $1",
      [w.servico],
    );
    const id = idDe(await aplicar(w, "mudar_preco", [precoItem(w.servico, 0, 5500)]));
    expect(await precoDe(w, w.servico)).toBe(5500);
    expect(await desfazer(w, id)).toEqual({ ok: true, mudancaId: expect.any(String) });
    const linha = await servico(w, w.servico);
    expect(linha.preco_centavos).toBe(0);
    expect(linha.tipo_preco).toBe("sob_orcamento");
    const pagina = await mudancas.listar(w.empresa);
    expect(pagina.mudancas).toHaveLength(2);
  });
});

describe("MP-L: listar e ler", () => {
  it("MP-L1 51 mudanças no mesmo instante: página 1 com 50 e cursor, página 2 com 1 e cursor nulo, sem repetir nem pular", async () => {
    const w = await mundoDono(a);
    // Gravadas como o dono do banco numa só transação, com o gatilho de criado_em desligado (como
    // envelhecerAcao): as 51 têm o mesmo criado_em, e só o id desempata.
    const conversa = (await abrirConversaDono(w)).id;
    await comoDonoAtor(a.dono, w.empresa, w.conta, async (c) => {
      await c.query("ALTER TABLE public.mudancas_config DISABLE TRIGGER mudancas_config_2_valida");
      for (let i = 1; i <= MUDANCAS_POR_PAGINA + 1; i += 1) {
        await c.query(
          `UPDATE public.acoes_dono SET estado = 'interrompida', resolvida_em = now()
            WHERE conversa_dono_id = $1 AND estado = 'executando'`,
          [conversa],
        );
        const { rows } = await c.query<{ id: string }>(
          `INSERT INTO public.acoes_dono (empresa_id, conversa_dono_id, conta_id, tipo, dados, resumo, seq_resumo)
           VALUES ($1, $2, $3, 'mudar_atendimento', $4, $5, $6) RETURNING id`,
          [
            w.empresa,
            conversa,
            w.conta,
            cifradoDeTeste(w.empresa, "acoes_dono.dados", "{}"),
            cifradoDeTeste(w.empresa, "acoes_dono.resumo", "Endereço"),
            1000 + i,
          ],
        );
        const acao = String(rows[0]?.id);
        await c.query("UPDATE public.acoes_dono SET estado = 'executando' WHERE id = $1", [acao]);
        await c.query(
          `INSERT INTO public.mudancas_config
             (empresa_id, origem, acao_id, conta_id, autor_nome, tipo, itens, dinheiro, resumo, criado_em)
           VALUES ($1, 'modo_dono', $2, $3, 'Dona Ju', 'mudar_atendimento', $4::jsonb, false, $5,
                   date_trunc('milliseconds', now()))`,
          [
            w.empresa,
            acao,
            w.conta,
            JSON.stringify([
              {
                alvo: "empresa",
                antes: { endereco: i === 1 ? null : `Rua ${i - 1}` },
                depois: { endereco: `Rua ${i}` },
              },
            ]),
            `Endereço: Rua ${i}`,
          ],
        );
      }
      await c.query("ALTER TABLE public.mudancas_config ENABLE TRIGGER mudancas_config_2_valida");
    });
    expect(await contarMudancas(w)).toBe(MUDANCAS_POR_PAGINA + 1);
    // Duas páginas numa transação sem índice (T3): sem `m.id DESC` a página 2 repete e pula linhas.
    const semIndice = criarMudancasConfig({ comEmpresa: comSemIndice });
    const p1 = await semIndice.listar(w.empresa);
    expect(p1.mudancas).toHaveLength(MUDANCAS_POR_PAGINA);
    expect(p1.proximo).not.toBeNull();
    const p2 = await semIndice.listar(w.empresa, p1.proximo ?? undefined);
    expect(p2.mudancas).toHaveLength(1);
    expect(p2.proximo).toBeNull();
    const ids = [...p1.mudancas, ...p2.mudancas].map((m) => m.id);
    expect(new Set(ids).size).toBe(51);
    const ordem = [...p1.mudancas, ...p2.mudancas];
    for (let i = 1; i < ordem.length; i += 1) {
      const x = ordem[i - 1];
      const y = ordem[i];
      if (!x || !y) {
        throw new Error("lista incompleta");
      }
      const xs = x.criadoEm.getTime();
      const ys = y.criadoEm.getTime();
      expect(xs > ys || (xs === ys && x.id > y.id)).toBe(true);
    }
  });

  it("MP-L2 vazio, e ler de id torto, inexistente e de outra empresa: página vazia e null", async () => {
    const w = await mundoDono(a);
    const b = await mundoDono(a);
    const doB = idDe(await aplicar(b, "mudar_preco", [precoItem(b.servico, 5000, 5500)]));
    expect(await mudancas.listar(w.empresa)).toEqual({ mudancas: [], proximo: null });
    expect(await mudancas.ler(w.empresa, "nao-e-uuid")).toBeNull();
    expect(await mudancas.ler(w.empresa, randomUUID())).toBeNull();
    expect(await mudancas.ler(w.empresa, doB)).toBeNull();
  });

  it("MP-L3 mudança desfeita e o desfazer dela: desfeita, desfazId e linhas", async () => {
    const w = await mundoDono(a);
    const id = idDe(await aplicar(w, "mudar_preco", [precoItem(w.servico, 5000, 5500)]));
    const d = await desfazer(w, id);
    if (!d.ok) {
      throw new Error("desfazer devia funcionar");
    }
    const original = await mudancas.ler(w.empresa, id);
    expect(original?.desfeita).toEqual({ id: d.mudancaId, em: expect.any(Date) });
    expect(original?.desfazId).toBeNull();
    const desfazendo = await mudancas.ler(w.empresa, d.mudancaId);
    expect(desfazendo?.desfazId).toBe(id);
    expect(desfazendo?.desfeita).toBeNull();
    expect(desfazendo?.linhas).toEqual(descreverItens(desfazendo?.itens ?? []));
    expect(original?.linhas).toEqual(descreverItens(original?.itens ?? []));
  });
});

describe("MP-B12 a hora é a da gravação, não a do começo da transação", () => {
  it("transação aberta antes e gravada depois sai depois do desfazer que commitou no meio; a lista põe a mais nova primeiro", async () => {
    const w = await mundoDono(a);
    const id0 = idDe(await aplicar(w, "mudar_preco", [precoItem(w.servico, 5000, 5500)]));
    const acao1 = await acaoDe(w, "mudar_preco");
    // A transação começa agora (now() é esta hora) e só grava depois de outra commitar.
    const c1 = await abrirTransacaoApp(w.empresa, w.conta);
    let idMeio = "";
    try {
      await c1.query("SELECT set_config('app.canal', 'modo_dono', true)");
      await new Promise((r) => setTimeout(r, 60));
      const desfeita = await desfazer(w, id0);
      expect(desfeita.ok).toBe(true);
      if (desfeita.ok) {
        idMeio = desfeita.mudancaId;
      }
      const gravada = await c1.query<{ id: string; criado_em: Date }>(
        `INSERT INTO public.mudancas_config
           (empresa_id, origem, acao_id, conta_id, autor_nome, tipo, itens, dinheiro, resumo)
         VALUES ($1, 'modo_dono', $2, $3, 'Dona Ju', 'mudar_preco', $4::jsonb, false, 'Corte: preço')
         RETURNING id, criado_em`,
        [w.empresa, acao1, w.conta, JSON.stringify([precoItem(w.servico, 5500, 6000)])],
      );
      await c1.query("COMMIT");
      const minha = gravada.rows[0];
      if (!minha) {
        throw new Error("sem linha");
      }
      const pagina = await mudancas.listar(w.empresa);
      expect(pagina.mudancas[0]?.id).toBe(minha.id);
      expect(pagina.mudancas[1]?.id).toBe(idMeio);
      expect(pagina.mudancas[0]?.criadoEm.getTime()).toBeGreaterThan(
        pagina.mudancas[1]?.criadoEm.getTime() ?? Number.POSITIVE_INFINITY,
      );
    } finally {
      await c1.end();
    }
  });
});

describe("MP-A24 divergência na secretaria, no horário e na empresa: ja_alterado, nada gravado", () => {
  it("secretaria: o tom mudou no painel depois do antes, e aplicar recusa", async () => {
    const w = await mundoDono(a);
    const primeira = await aplicar(w, "mudar_atendimento", [
      { alvo: "secretaria", antes: { tom: "informal" }, depois: { tom: "formal" } },
    ]);
    expect(primeira.ok).toBe(true);
    await painel(w, "UPDATE public.secretaria_config SET tom = 'informal' WHERE empresa_id = $1", [
      w.empresa,
    ]);
    const r = await aplicar(w, "mudar_atendimento", [
      { alvo: "secretaria", antes: { tom: "formal" }, depois: { tom: "informal" } },
    ]);
    expect(r).toEqual({ ok: false, motivo: "ja_alterado" });
    expect((await secretariaDe(w))?.tom).toBe("informal");
    expect(await contarMudancas(w)).toBe(1);
  });

  it("horário: o fim da manhã de sábado mudou no painel depois do antes, e aplicar recusa", async () => {
    const w = await mundoDono(a);
    await painel(
      w,
      "UPDATE public.horarios_funcionamento SET fim = '12:30' WHERE dia_semana = 6 AND to_char(inicio, 'HH24:MI') = '09:00'",
    );
    const r = await aplicar(w, "mudar_horario", [
      {
        alvo: "horario",
        dia: 6,
        antes: [
          { inicio: "09:00", fim: "12:00" },
          { inicio: "13:00", fim: "18:00" },
        ],
        depois: [{ inicio: "09:00", fim: "14:00" }],
      },
    ]);
    expect(r).toEqual({ ok: false, motivo: "ja_alterado" });
    expect(await contarMudancas(w)).toBe(0);
  });

  it("empresa: o endereço mudou no painel depois do antes, e aplicar recusa", async () => {
    const w = await mundoDono(a);
    await painel(w, "UPDATE public.empresas SET endereco = $1 WHERE id = $2", [
      "Outra Rua, 2",
      w.empresa,
    ]);
    const r = await aplicar(w, "mudar_atendimento", [
      { alvo: "empresa", antes: { endereco: null }, depois: { endereco: "Rua das Flores, 10" } },
    ]);
    expect(r).toEqual({ ok: false, motivo: "ja_alterado" });
    expect(await contarMudancas(w)).toBe(0);
  });
});

describe("MP-A26 e MP-A27 (rodada 2): tipo do desfazer (R15) e preço zero que vira sob orçamento (D15)", () => {
  it("MP-A27 (R15) o desfazer de um desconto grava tipo mudar_desconto na linha do desfazer", async () => {
    const w = await cenaDono(a);
    await painel(
      w,
      "UPDATE public.regras_orcamento SET desconto_maximo_pct = 10 WHERE empresa_id = $1",
      [w.empresa],
    );
    const id = idDe(
      await aplicar(w, "mudar_desconto", [
        { alvo: "regras", antes: { descontoMaximoPct: 10 }, depois: { descontoMaximoPct: 15 } },
      ]),
    );
    expect(await desfazer(w, id)).toEqual({ ok: true, mudancaId: expect.any(String) });
    const linhas = await consulta<{ origem: string; tipo: string }>(
      w,
      "SELECT origem, tipo FROM public.mudancas_config WHERE empresa_id = $1 ORDER BY criado_em, id",
      [w.empresa],
    );
    expect(linhas).toEqual([
      { origem: "modo_dono", tipo: "mudar_desconto" },
      { origem: "desfazer", tipo: "mudar_desconto" },
    ]);
  });

  it("MP-A26 (D15) preço 0 de forma fixo que vira sob orçamento passa: a saída do preço zero", async () => {
    const w = await mundoDono(a);
    await painel(
      w,
      "UPDATE public.servicos SET preco_centavos = 0, tipo_preco = 'fixo' WHERE id = $1",
      [w.servico],
    );
    const r = await aplicar(w, "mudar_preco", [
      {
        alvo: "servico",
        id: w.servico,
        nome: "Corte",
        antes: { tipoPreco: "fixo" },
        depois: { tipoPreco: "sob_orcamento" },
      },
    ]);
    expect(r).toMatchObject({ ok: true });
    const linha = await servico(w, w.servico);
    expect(linha.tipo_preco).toBe("sob_orcamento");
    expect(linha.preco_centavos).toBe(0);
  });
});

describe("MP-U14 (D20, antes P1/D19) o desfazer não deixa serviço a R$ 0,00 fora de sob orçamento", () => {
  /** A mudança de forma do Corte (fixo para sob orçamento), com o preço de 5000 mantido. */
  const corteParaSob = (w: MundoDono): ItemMudanca => ({
    alvo: "servico",
    id: w.servico,
    nome: "Corte",
    antes: { tipoPreco: "fixo" },
    depois: { tipoPreco: "sob_orcamento" },
  });

  it("cenário da revisão 3 (D20): Corte sob a R$ 0,00; mensagem põe R$ 60,00; o painel troca a forma para fixo; o desfazer recusa preco_zerado, nada gravado", async () => {
    const w = await mundoDono(a);
    await painel(
      w,
      "UPDATE public.servicos SET preco_centavos = 0, tipo_preco = 'sob_orcamento' WHERE id = $1",
      [w.servico],
    );
    const id = idDe(await aplicar(w, "mudar_preco", [precoItem(w.servico, 0, 6000)]));
    await painel(w, "UPDATE public.servicos SET tipo_preco = 'fixo' WHERE id = $1", [w.servico]);
    expect(await desfazer(w, id)).toEqual({ ok: false, motivo: "preco_zerado" });
    const linha = await servico(w, w.servico);
    expect(linha.preco_centavos).toBe(6000);
    expect(linha.tipo_preco).toBe("fixo");
    expect(await contarMudancas(w)).toBe(1);
  });

  it("forma final a_partir_de com R$ 0,00 no banco (D20): o desfazer recusa preco_zerado", async () => {
    const w = await mundoDono(a);
    await painel(w, "UPDATE public.servicos SET tipo_preco = 'a_partir_de' WHERE id = $1", [
      w.servico,
    ]);
    const id = idDe(
      await aplicar(w, "mudar_preco", [
        {
          alvo: "servico",
          id: w.servico,
          nome: "Corte",
          antes: { tipoPreco: "a_partir_de" },
          depois: { tipoPreco: "fixo" },
        },
      ]),
    );
    await painel(w, "UPDATE public.servicos SET preco_centavos = 0 WHERE id = $1", [w.servico]);
    expect(await desfazer(w, id)).toEqual({ ok: false, motivo: "preco_zerado" });
    const linha = await servico(w, w.servico);
    expect(linha.preco_centavos).toBe(0);
    expect(linha.tipo_preco).toBe("fixo");
    expect(await contarMudancas(w)).toBe(1);
  });

  it("divergência tem precedência (D20): a lista em que um serviço divergiu e outro cairia em preco_zerado devolve ja_alterado só com o que divergiu", async () => {
    const w = await mundoDono(a);
    const mechas = await semearServico(a, w.empresa, { nome: "Mechas", precoCentavos: 4000 });
    const id = idDe(
      await aplicar(w, "mudar_preco", [
        corteParaSob(w),
        {
          alvo: "servico",
          id: mechas,
          nome: "Mechas",
          antes: { precoCentavos: 4000 },
          depois: { precoCentavos: 4500 },
        },
      ]),
    );
    // O Corte vai a R$ 0,00 (cairia em preco_zerado) e as Mechas divergem: vale ja_alterado.
    await painel(w, "UPDATE public.servicos SET preco_centavos = 0 WHERE id = $1", [w.servico]);
    await painel(w, "UPDATE public.servicos SET preco_centavos = 4800 WHERE id = $1", [mechas]);
    expect(await desfazer(w, id)).toEqual({
      ok: false,
      motivo: "ja_alterado",
      atual: [{ rotulo: "Mechas: preço", antes: "R$ 45,00", depois: "R$ 48,00" }],
    });
    const corte = await servico(w, w.servico);
    expect(corte.preco_centavos).toBe(0);
    expect(corte.tipo_preco).toBe("sob_orcamento");
    expect((await servico(w, mechas)).preco_centavos).toBe(4800);
    expect(await contarMudancas(w)).toBe(1);
  });

  it("depois da recusa, o painel põe um preço diferente de zero e o desfazer passa (D20)", async () => {
    const w = await mundoDono(a);
    const id = idDe(await aplicar(w, "mudar_preco", [corteParaSob(w)]));
    await painel(w, "UPDATE public.servicos SET preco_centavos = 0 WHERE id = $1", [w.servico]);
    expect(await desfazer(w, id)).toEqual({ ok: false, motivo: "preco_zerado" });
    await painel(w, "UPDATE public.servicos SET preco_centavos = 4000 WHERE id = $1", [w.servico]);
    expect(await desfazer(w, id)).toEqual({ ok: true, mudancaId: expect.any(String) });
    const linha = await servico(w, w.servico);
    expect(linha.tipo_preco).toBe("fixo");
    expect(linha.preco_centavos).toBe(4000);
    expect(await contarMudancas(w)).toBe(2);
  });

  it("cenário S2: Corte fixo vira sob orçamento; o painel põe R$ 0,00; o desfazer recusa preco_zerado e nada muda", async () => {
    const w = await mundoDono(a);
    const id = idDe(await aplicar(w, "mudar_preco", [corteParaSob(w)]));
    await painel(w, "UPDATE public.servicos SET preco_centavos = 0 WHERE id = $1", [w.servico]);
    expect(await desfazer(w, id)).toEqual({ ok: false, motivo: "preco_zerado" });
    const linha = await servico(w, w.servico);
    expect(linha.tipo_preco).toBe("sob_orcamento");
    expect(linha.preco_centavos).toBe(0);
    expect(await contarMudancas(w)).toBe(1);
  });

  it("a mesma recusa numa lista de dois serviços: nenhum dos dois volta e não há linha de desfazer", async () => {
    const w = await mundoDono(a);
    const mechas = await semearServico(a, w.empresa, { nome: "Mechas", precoCentavos: 0 });
    await painel(w, "UPDATE public.servicos SET tipo_preco = 'sob_orcamento' WHERE id = $1", [
      mechas,
    ]);
    const id = idDe(
      await aplicar(w, "mudar_preco", [
        {
          alvo: "servico",
          id: mechas,
          nome: "Mechas",
          antes: { precoCentavos: 0 },
          depois: { precoCentavos: 6000 },
        },
        corteParaSob(w),
      ]),
    );
    expect(await precoDe(w, mechas)).toBe(6000);
    await painel(w, "UPDATE public.servicos SET preco_centavos = 0 WHERE id = $1", [w.servico]);
    expect(await desfazer(w, id)).toEqual({ ok: false, motivo: "preco_zerado" });
    expect((await servico(w, mechas)).preco_centavos).toBe(6000);
    expect((await servico(w, w.servico)).tipo_preco).toBe("sob_orcamento");
    // Uma mudança (dois itens), nenhuma linha de desfazer.
    expect(await contarMudancas(w)).toBe(1);
  });

  it("a forma final sob orçamento volta normal, mesmo com R$ 0,00 no banco (sob não precisa de preço)", async () => {
    const w = await mundoDono(a);
    await painel(w, "UPDATE public.servicos SET tipo_preco = 'sob_orcamento' WHERE id = $1", [
      w.servico,
    ]);
    const id = idDe(
      await aplicar(w, "mudar_preco", [
        {
          alvo: "servico",
          id: w.servico,
          nome: "Corte",
          antes: { tipoPreco: "sob_orcamento" },
          depois: { tipoPreco: "fixo" },
        },
      ]),
    );
    await painel(w, "UPDATE public.servicos SET preco_centavos = 0 WHERE id = $1", [w.servico]);
    expect(await desfazer(w, id)).toEqual({ ok: true, mudancaId: expect.any(String) });
    const linha = await servico(w, w.servico);
    expect(linha.tipo_preco).toBe("sob_orcamento");
    expect(linha.preco_centavos).toBe(0);
  });

  it("trocar só a forma com R$ 50,00 no banco volta normal (a recusa só vale com preço zero)", async () => {
    const w = await mundoDono(a);
    const id = idDe(await aplicar(w, "mudar_preco", [corteParaSob(w)]));
    expect(await desfazer(w, id)).toEqual({ ok: true, mudancaId: expect.any(String) });
    const linha = await servico(w, w.servico);
    expect(linha.tipo_preco).toBe("fixo");
    expect(linha.preco_centavos).toBe(5000);
  });

  it("com precoCentavos no item, o R$ 0,00 que o painel pôs é divergência (ja_alterado), não preco_zerado", async () => {
    const w = await mundoDono(a);
    const id = idDe(
      await aplicar(w, "mudar_preco", [
        {
          alvo: "servico",
          id: w.servico,
          nome: "Corte",
          antes: { precoCentavos: 5000, tipoPreco: "fixo" },
          depois: { precoCentavos: 5500, tipoPreco: "sob_orcamento" },
        },
      ]),
    );
    await painel(w, "UPDATE public.servicos SET preco_centavos = 0 WHERE id = $1", [w.servico]);
    expect(await desfazer(w, id)).toEqual({
      ok: false,
      motivo: "ja_alterado",
      atual: [{ rotulo: "Corte: preço", antes: "R$ 55,00", depois: "R$ 0,00" }],
    });
    expect((await servico(w, w.servico)).preco_centavos).toBe(0);
    expect(await contarMudancas(w)).toBe(1);
  });

  it("um desfazer que só mexe no nome passa, mesmo com R$ 0,00 fixo no banco (a regra olha a forma que volta)", async () => {
    const w = await mundoDono(a);
    const id = idDe(
      await aplicar(w, "mudar_servico", [
        {
          alvo: "servico",
          id: w.servico,
          nome: "Corte",
          antes: { nome: "Corte" },
          depois: { nome: "Corte masculino" },
        } as ItemMudanca,
      ]),
    );
    await painel(w, "UPDATE public.servicos SET preco_centavos = 0 WHERE id = $1", [w.servico]);
    expect(await desfazer(w, id)).toEqual({ ok: true, mudancaId: expect.any(String) });
    expect((await servico(w, w.servico)).nome).toBe("Corte");
    expect(await precoDe(w, w.servico)).toBe(0);
  });

  it("o item que traz precoCentavos 0 volta (D13): o preço era mesmo zero sob orçamento antes da mudança", async () => {
    const w = await mundoDono(a);
    await painel(
      w,
      "UPDATE public.servicos SET preco_centavos = 0, tipo_preco = 'sob_orcamento' WHERE id = $1",
      [w.servico],
    );
    const id = idDe(
      await aplicar(w, "mudar_preco", [
        {
          alvo: "servico",
          id: w.servico,
          nome: "Corte",
          antes: { precoCentavos: 0, tipoPreco: "sob_orcamento" },
          depois: { precoCentavos: 5500, tipoPreco: "fixo" },
        },
      ]),
    );
    expect(await desfazer(w, id)).toEqual({ ok: true, mudancaId: expect.any(String) });
    const linha = await servico(w, w.servico);
    expect(linha.preco_centavos).toBe(0);
    expect(linha.tipo_preco).toBe("sob_orcamento");
  });
});
