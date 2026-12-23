import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { comCanalDeAuditoria } from "../src/db/canal-auditoria.ts";
import { obterCofre } from "../src/db/chaves.ts";
import { alterarServico } from "../src/db/configuracao.ts";
import {
  criarMudancasConfig,
  type MudancaDetalhada,
  type MudancasConfig,
  type ResultadoAplicar,
  type ResultadoDesfazer,
} from "../src/db/mudancas-config.ts";
import { criarOrcamentosPainel, type OrcamentosPainel } from "../src/db/orcamentos-painel.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  descreverItens,
  type ItemMudanca,
  lerItens,
  mexeEmDinheiro,
  TIPOS_MUDANCA,
  type TipoMudanca,
  tipoAceitaItens,
} from "../src/dominio/mudancas.ts";
import {
  type Ambiente as AmbienteAcesso,
  abrirAmbiente as abrirAmbienteAcesso,
  contaComSenha,
  entrarComSucesso,
  fecharAmbiente as fecharAmbienteAcesso,
  limparBanco,
  novoNavegador,
  postarLogado,
} from "./ajudantes/acesso.ts";
import {
  type Ambiente,
  abrirAmbiente,
  cifradoDeTeste,
  comoDonoAtor,
  fecharAmbiente,
  limparTudo,
  prepararCifra,
} from "./ajudantes/agenda.ts";
import { comoDono, criarEmpresa } from "./ajudantes/banco.ts";
import { abrirConversaDono, type MundoDono, mundoDono } from "./ajudantes/modo-dono.ts";
import {
  type AmbienteOrcWeb,
  abrirAmbienteOrcWeb,
  comoDonoDaA,
  fecharAmbienteOrcWeb,
  recomecarOrcWeb,
} from "./ajudantes/orcamentos-web.ts";
import { cobrarOnline } from "./ajudantes/pagamento.ts";
import { obter } from "./ajudantes/web.ts";

/**
 * Fatia B1 PR A, etapa 3 (PG29): a cobrança na reserva só fica ligada com preço fixo acima de zero.
 * Quando um caminho muda o preço ou a forma e isso a tira de lá, ela é desligada na mesma gravação
 * e a tela (ou o histórico) avisa. Três caminhos: o painel (serviço), as regras de orçamento e a
 * mudança por mensagem (aplicar e desfazer). Banco real, pelo app (zapat_app).
 */

const FRASE_SERVICO_SEM_COBRANCA =
  "Serviço salvo. A cobrança online deste serviço foi desligada, porque ela só funciona com preço fixo acima de zero.";
const FRASE_REGRAS_SEM_COBRANCA =
  "Regras do serviço guardadas. A cobrança online deste serviço foi desligada, porque ela só funciona com preço fixo acima de zero.";

let a: Ambiente;
let mudancas: MudancasConfig;
let painelOrc: OrcamentosPainel;

beforeAll(async () => {
  a = await abrirAmbiente();
  mudancas = criarMudancasConfig({ comEmpresa: a.comEmpresa });
  painelOrc = criarOrcamentosPainel({
    comEmpresa: a.comEmpresa,
    cofre: obterCofre(),
    armazenamento: null,
  });
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

/** Lê como dono da empresa (tabelas de empresa têm RLS forçada: sem a empresa, volta vazio). */
async function noBanco<T extends Record<string, unknown>>(
  w: { readonly empresa: EmpresaId; readonly conta: ContaId },
  sql: string,
  valores: unknown[] = [],
): Promise<T[]> {
  return comoDonoAtor(a.dono, w.empresa, w.conta, async (c) => {
    const { rows } = await c.query<T>(sql, valores);
    return rows;
  });
}

/** Põe o serviço do mundo (Corte) na forma, no preço e com a cobrança pedida. */
async function prepararServico(
  w: MundoDono,
  tipo: "fixo" | "a_partir_de" | "sob_orcamento",
  precoCentavos: number,
  cobrar: boolean,
): Promise<void> {
  await comoDonoAtor(a.dono, w.empresa, w.conta, (c) =>
    c.query(
      "UPDATE public.servicos SET cobrar_online = false, tipo_preco = $2, preco_centavos = $3 WHERE id = $1",
      [w.servico, tipo, precoCentavos],
    ),
  );
  if (cobrar) {
    await cobrarOnline(a, w.empresa, w.servico);
  }
}

async function estadoDoServico(
  w: MundoDono,
): Promise<{ tipo_preco: string; preco_centavos: number; cobrar_online: boolean }> {
  const r = await noBanco<{ tipo_preco: string; preco_centavos: number; cobrar_online: boolean }>(
    w,
    "SELECT tipo_preco, preco_centavos, cobrar_online FROM public.servicos WHERE id = $1",
    [w.servico],
  );
  const linha = r[0];
  if (!linha) {
    throw new Error("serviço sumiu no teste");
  }
  return linha;
}

let sequenciaAcao = 0;

/** Uma ação do Modo Dono em `executando` (o "sim" dado), do tipo da mudança. */
async function acaoDe(w: MundoDono, tipo: TipoMudanca): Promise<string> {
  const conversa = (await abrirConversaDono(w)).id;
  sequenciaAcao += 1;
  const seq = sequenciaAcao;
  return comoDonoAtor(a.dono, w.empresa, w.conta, async (c) => {
    await c.query(
      "UPDATE public.acoes_dono SET estado = 'descartada', resolvida_em = now() WHERE conversa_dono_id = $1 AND estado = 'aberta'",
      [conversa],
    );
    await c.query(
      "UPDATE public.acoes_dono SET estado = 'interrompida', resolvida_em = now() WHERE conversa_dono_id = $1 AND estado = 'executando'",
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
        cifradoDeTeste(w.empresa, "acoes_dono.dados", "{}"),
        cifradoDeTeste(w.empresa, "acoes_dono.resumo", "Mudar o serviço."),
        seq,
      ],
    );
    const id = String(rows[0]?.id);
    await c.query("UPDATE public.acoes_dono SET estado = 'executando' WHERE id = $1", [id]);
    return id;
  });
}

const RESUMO = "Mudança de teste do serviço Corte.";

async function aplicar(
  w: MundoDono,
  tipo: TipoMudanca,
  itens: ItemMudanca[],
  conta: ContaId = w.conta,
): Promise<ResultadoAplicar> {
  const acaoId = await acaoDe(w, tipo);
  return comCanalDeAuditoria("modo_dono", () =>
    a.comEmpresa(
      w.empresa,
      (tx) =>
        mudancas.aplicar(tx, {
          empresaId: w.empresa,
          contaId: conta,
          acaoId,
          tipo,
          itens,
          resumo: RESUMO,
        }),
      { atorId: conta },
    ),
  );
}

function idDe(r: ResultadoAplicar): string {
  if (!r.ok) {
    throw new Error(`aplicar recusado: ${r.motivo}`);
  }
  return r.mudancaId;
}

function desfazer(w: MundoDono, mudancaId: string): Promise<ResultadoDesfazer> {
  return mudancas.desfazer(w.empresa, w.conta, mudancaId);
}

async function lerMudanca(w: MundoDono, id: string): Promise<MudancaDetalhada> {
  const m = await mudancas.ler(w.empresa, id);
  if (!m) {
    throw new Error("mudança sumiu no teste");
  }
  return m;
}

async function contarMudancas(w: MundoDono): Promise<number> {
  const r = await noBanco<{ n: number }>(
    w,
    "SELECT count(*)::int AS n FROM public.mudancas_config",
  );
  return Number(r[0]?.n);
}

function itemPreco(id: string, antes: object, depois: object): ItemMudanca {
  return { alvo: "servico", id, nome: "Corte", antes, depois } as ItemMudanca;
}

// ---------------------------------------------------------------------------------------------
// Painel: o serviço (alterarServico)
// ---------------------------------------------------------------------------------------------

describe("PG29 painel: salvar o serviço (alterarServico)", () => {
  const dados = (precoCentavos: number) => ({
    nome: "Corte",
    descricao: null,
    duracaoMin: 30,
    precoCentavos,
  });

  it("PG29-P1 fixo 8000 ligada, preço 9000: ok e segue ligada", async () => {
    const w = await mundoDono(a);
    await prepararServico(w, "fixo", 8000, true);
    expect(await alterarServico(w.empresa, w.conta, w.servico, dados(9000))).toBe("ok");
    expect(await estadoDoServico(w)).toEqual({
      tipo_preco: "fixo",
      preco_centavos: 9000,
      cobrar_online: true,
    });
  });

  it("PG29-P2 fixo 8000 ligada, preço 1 centavo: ok e segue ligada (o menor preço acima de zero)", async () => {
    const w = await mundoDono(a);
    await prepararServico(w, "fixo", 8000, true);
    expect(await alterarServico(w.empresa, w.conta, w.servico, dados(1))).toBe("ok");
    expect((await estadoDoServico(w)).cobrar_online).toBe(true);
  });

  it("PG29-P3 fixo 8000 ligada, preço 0: ok_cobranca_desligada e desligada", async () => {
    const w = await mundoDono(a);
    await prepararServico(w, "fixo", 8000, true);
    expect(await alterarServico(w.empresa, w.conta, w.servico, dados(0))).toBe(
      "ok_cobranca_desligada",
    );
    expect(await estadoDoServico(w)).toEqual({
      tipo_preco: "fixo",
      preco_centavos: 0,
      cobrar_online: false,
    });
  });

  it("PG29-P4 fixo 8000 desligada, preço 0: ok (nada estava ligado, nada a avisar)", async () => {
    const w = await mundoDono(a);
    await prepararServico(w, "fixo", 8000, false);
    expect(await alterarServico(w.empresa, w.conta, w.servico, dados(0))).toBe("ok");
    expect((await estadoDoServico(w)).cobrar_online).toBe(false);
  });

  it("PG29-P5 outra empresa com o mesmo id: nao_encontrado, nada muda", async () => {
    const w = await mundoDono(a);
    const b = await mundoDono(a, { nome: "Salão B" });
    await prepararServico(w, "fixo", 8000, true);
    // Outro nome: a outra empresa já tem um "Corte", e isso daria nome_repetido antes de chegar aqui.
    expect(
      await alterarServico(b.empresa, b.conta, w.servico, { ...dados(0), nome: "Corte novo" }),
    ).toBe("nao_encontrado");
    expect(await estadoDoServico(w)).toEqual({
      tipo_preco: "fixo",
      preco_centavos: 8000,
      cobrar_online: true,
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Painel: as regras de orçamento do serviço (salvarRegrasDoServico)
// ---------------------------------------------------------------------------------------------

describe("PG29 painel: regras de orçamento do serviço (salvarRegrasDoServico)", () => {
  it("PG29-R1 fixo 8000 ligada, a partir de: { ok, cobrancaDesligada } e desligada", async () => {
    const w = await mundoDono(a);
    await prepararServico(w, "fixo", 8000, true);
    const r = await painelOrc.salvarRegrasDoServico(w.empresa, w.conta, w.servico, {
      tipoPreco: "a_partir_de",
      descontoMaximoPct: null,
      perguntas: [],
    });
    expect(r).toStrictEqual({ ok: true, cobrancaDesligada: true });
    expect((await estadoDoServico(w)).cobrar_online).toBe(false);
  });

  it("PG29-R2 fixo 8000 ligada, sob orçamento: { ok, cobrancaDesligada } e desligada", async () => {
    const w = await mundoDono(a);
    await prepararServico(w, "fixo", 8000, true);
    const r = await painelOrc.salvarRegrasDoServico(w.empresa, w.conta, w.servico, {
      tipoPreco: "sob_orcamento",
      descontoMaximoPct: null,
      perguntas: [],
    });
    expect(r).toStrictEqual({ ok: true, cobrancaDesligada: true });
    expect((await estadoDoServico(w)).cobrar_online).toBe(false);
  });

  it("PG29-R3 fixo 8000 ligada, fixo com desconto 10: { ok } sem o campo, segue ligada", async () => {
    const w = await mundoDono(a);
    await prepararServico(w, "fixo", 8000, true);
    const r = await painelOrc.salvarRegrasDoServico(w.empresa, w.conta, w.servico, {
      tipoPreco: "fixo",
      descontoMaximoPct: 10,
      perguntas: [],
    });
    expect(r).toStrictEqual({ ok: true });
    expect((await estadoDoServico(w)).cobrar_online).toBe(true);
  });

  it("PG29-R6 fixo com 1 centavo, ligada, fixo com desconto: { ok } e segue ligada (1 centavo é acima de zero)", async () => {
    const w = await mundoDono(a);
    await prepararServico(w, "fixo", 1, true);
    const r = await painelOrc.salvarRegrasDoServico(w.empresa, w.conta, w.servico, {
      tipoPreco: "fixo",
      descontoMaximoPct: 10,
      perguntas: [],
    });
    expect(r).toStrictEqual({ ok: true });
    expect((await estadoDoServico(w)).cobrar_online).toBe(true);
  });

  it("PG29-R4 a partir de, desligada, volta a fixo: { ok } e segue desligada (não religa sozinho)", async () => {
    const w = await mundoDono(a);
    await prepararServico(w, "a_partir_de", 8000, false);
    const r = await painelOrc.salvarRegrasDoServico(w.empresa, w.conta, w.servico, {
      tipoPreco: "fixo",
      descontoMaximoPct: null,
      perguntas: [],
    });
    expect(r).toStrictEqual({ ok: true });
    expect(await estadoDoServico(w)).toEqual({
      tipo_preco: "fixo",
      preco_centavos: 8000,
      cobrar_online: false,
    });
  });

  it("PG29-R5 outra empresa com o mesmo id: nao_encontrado, nada muda", async () => {
    const w = await mundoDono(a);
    const b = await mundoDono(a, { nome: "Salão B" });
    await prepararServico(w, "fixo", 8000, true);
    expect(
      await painelOrc.salvarRegrasDoServico(b.empresa, b.conta, w.servico, {
        tipoPreco: "a_partir_de",
        descontoMaximoPct: null,
        perguntas: [],
      }),
    ).toEqual({ ok: false, motivo: "nao_encontrado" });
    expect(await estadoDoServico(w)).toEqual({
      tipo_preco: "fixo",
      preco_centavos: 8000,
      cobrar_online: true,
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Mudança por mensagem: aplicar e desfazer
// ---------------------------------------------------------------------------------------------

describe("PG29 mensagem: aplicar", () => {
  it("PG29-M1 fixo 8000 ligada, forma a partir de: desligada, versão com cobrarOnline true para false", async () => {
    const w = await mundoDono(a);
    await prepararServico(w, "fixo", 8000, true);
    const r = await aplicar(w, "mudar_preco", [
      itemPreco(w.servico, { tipoPreco: "fixo" }, { tipoPreco: "a_partir_de" }),
    ]);
    expect(r).toEqual({ ok: true, mudancaId: expect.any(String), avisos: 1 });
    expect((await estadoDoServico(w)).cobrar_online).toBe(false);
    const m = await lerMudanca(w, idDe(r));
    expect(m.itens).toEqual([
      expect.objectContaining({
        antes: { tipoPreco: "fixo", cobrarOnline: true },
        depois: { tipoPreco: "a_partir_de", cobrarOnline: false },
      }),
    ]);
    expect(m.linhas).toEqual([
      { rotulo: "Corte: forma de cobrança", antes: "preço fixo", depois: "a partir de" },
      { rotulo: "Corte: cobrança na reserva", antes: "ligada", depois: "desligada" },
    ]);
    expect(m.dinheiro).toBe(true);
  });

  it("PG29-M2 fixo 8000 ligada, preço 9000: segue ligada, versão sem cobrarOnline", async () => {
    const w = await mundoDono(a);
    await prepararServico(w, "fixo", 8000, true);
    const r = await aplicar(w, "mudar_preco", [
      itemPreco(w.servico, { precoCentavos: 8000 }, { precoCentavos: 9000 }),
    ]);
    expect((await estadoDoServico(w)).cobrar_online).toBe(true);
    const m = await lerMudanca(w, idDe(r));
    expect(m.itens[0]).not.toHaveProperty("antes.cobrarOnline");
    expect(m.itens[0]).not.toHaveProperty("depois.cobrarOnline");
  });

  it("PG29-M7 fixo 8000 ligada, preço 1 centavo: segue ligada (1 centavo é acima de zero)", async () => {
    const w = await mundoDono(a);
    await prepararServico(w, "fixo", 8000, true);
    await aplicar(w, "mudar_preco", [
      itemPreco(w.servico, { precoCentavos: 8000 }, { precoCentavos: 1 }),
    ]);
    expect(await estadoDoServico(w)).toEqual({
      tipo_preco: "fixo",
      preco_centavos: 1,
      cobrar_online: true,
    });
  });

  it("PG29-M3 fixo 8000 desligada, a partir de: versão sem cobrarOnline (nada estava ligado)", async () => {
    const w = await mundoDono(a);
    await prepararServico(w, "fixo", 8000, false);
    const r = await aplicar(w, "mudar_preco", [
      itemPreco(w.servico, { tipoPreco: "fixo" }, { tipoPreco: "a_partir_de" }),
    ]);
    const m = await lerMudanca(w, idDe(r));
    expect(m.itens[0]).not.toHaveProperty("antes.cobrarOnline");
    expect(m.linhas.map((l) => l.rotulo)).toEqual(["Corte: forma de cobrança"]);
  });

  it("PG29-M4 dinheiro: 1 aviso na fila para o dono (uma linha em avisos_email por dono)", async () => {
    const w = await mundoDono(a);
    await prepararServico(w, "fixo", 8000, true);
    const r = await aplicar(w, "mudar_preco", [
      itemPreco(w.servico, { tipoPreco: "fixo" }, { tipoPreco: "a_partir_de" }),
    ]);
    expect(r).toMatchObject({ ok: true, avisos: 1 });
    const avisos = await noBanco<{ n: number }>(
      w,
      "SELECT count(*)::int AS n FROM public.avisos_email WHERE mudanca_id = $1",
      [idDe(r)],
    );
    expect(Number(avisos[0]?.n)).toBe(1);
  });

  it("PG29-M5 entrada: cobrarOnline vindo de fora em mudar_preco e em mudar_servico: dado_invalido", async () => {
    const w = await mundoDono(a);
    await prepararServico(w, "fixo", 8000, true);
    expect(
      await aplicar(w, "mudar_preco", [
        itemPreco(
          w.servico,
          { precoCentavos: 8000, cobrarOnline: true },
          { precoCentavos: 9000, cobrarOnline: false },
        ),
      ]),
    ).toEqual({ ok: false, motivo: "dado_invalido" });
    expect(
      await aplicar(w, "mudar_servico", [
        itemPreco(
          w.servico,
          { duracaoMin: 30, cobrarOnline: true },
          { duracaoMin: 45, cobrarOnline: false },
        ),
      ]),
    ).toEqual({ ok: false, motivo: "dado_invalido" });
    expect(await contarMudancas(w)).toBe(0);
    expect((await estadoDoServico(w)).cobrar_online).toBe(true);
  });

  it("PG29-M6 outra empresa com o mesmo id: nao_encontrado, nada muda", async () => {
    const w = await mundoDono(a);
    const b = await mundoDono(a, { nome: "Salão B" });
    await prepararServico(w, "fixo", 8000, true);
    expect(
      await aplicar(b, "mudar_preco", [
        itemPreco(w.servico, { tipoPreco: "fixo" }, { tipoPreco: "a_partir_de" }),
      ]),
    ).toEqual({ ok: false, motivo: "nao_encontrado" });
    expect((await estadoDoServico(w)).cobrar_online).toBe(true);
    expect(await contarMudancas(b)).toBe(0);
  });
});

describe("PG29 mensagem: desfazer", () => {
  it("PG29-U1 o 1º caso de mensagem (fixo 8000 ligada, a partir de): desfazer volta a fixo e ligada", async () => {
    const w = await mundoDono(a);
    await prepararServico(w, "fixo", 8000, true);
    const id = idDe(
      await aplicar(w, "mudar_preco", [
        itemPreco(w.servico, { tipoPreco: "fixo" }, { tipoPreco: "a_partir_de" }),
      ]),
    );
    expect(await desfazer(w, id)).toEqual({ ok: true, mudancaId: expect.any(String) });
    expect(await estadoDoServico(w)).toEqual({
      tipo_preco: "fixo",
      preco_centavos: 8000,
      cobrar_online: true,
    });
  });

  it("PG29-U2 a partir de para fixo por mensagem, depois ligada: desfazer volta a a partir de, desligada, com cobrarOnline true para false", async () => {
    const w = await mundoDono(a);
    await prepararServico(w, "a_partir_de", 8000, false);
    const id = idDe(
      await aplicar(w, "mudar_preco", [
        itemPreco(w.servico, { tipoPreco: "a_partir_de" }, { tipoPreco: "fixo" }),
      ]),
    );
    expect((await estadoDoServico(w)).cobrar_online).toBe(false);
    await cobrarOnline(a, w.empresa, w.servico);
    expect((await estadoDoServico(w)).cobrar_online).toBe(true);
    const d = await desfazer(w, id);
    expect(d).toEqual({ ok: true, mudancaId: expect.any(String) });
    expect(await estadoDoServico(w)).toEqual({
      tipo_preco: "a_partir_de",
      preco_centavos: 8000,
      cobrar_online: false,
    });
    const m = await lerMudanca(w, (d as { mudancaId: string }).mudancaId);
    expect(m.itens[0]).toMatchObject({
      antes: { tipoPreco: "fixo", cobrarOnline: true },
      depois: { tipoPreco: "a_partir_de", cobrarOnline: false },
    });
    expect(m.linhas.map((l) => l.rotulo)).toEqual([
      "Corte: forma de cobrança",
      "Corte: cobrança na reserva",
    ]);
  });

  it("PG29-U3 o 1º caso, e alguém mudou a forma e a cobrança no meio: ja_alterado, nada gravado", async () => {
    const w = await mundoDono(a);
    await prepararServico(w, "fixo", 8000, true);
    const id = idDe(
      await aplicar(w, "mudar_preco", [
        itemPreco(w.servico, { tipoPreco: "fixo" }, { tipoPreco: "a_partir_de" }),
      ]),
    );
    await prepararServico(w, "fixo", 8000, true);
    const antes = await contarMudancas(w);
    const r = await desfazer(w, id);
    expect(r.ok).toBe(false);
    if (r.ok || r.motivo !== "ja_alterado") {
      throw new Error(`esperado ja_alterado, veio ${JSON.stringify(r)}`);
    }
    expect(r.atual.map((l) => l.rotulo)).toContain("Corte: cobrança na reserva");
    expect(await contarMudancas(w)).toBe(antes);
    expect(await estadoDoServico(w)).toEqual({
      tipo_preco: "fixo",
      preco_centavos: 8000,
      cobrar_online: true,
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Telas (web): a frase quando desligou, a de hoje quando não
// ---------------------------------------------------------------------------------------------

describe("PG29 web: a tela de Serviços avisa quando desliga a cobrança", () => {
  let s: AmbienteAcesso;
  let empresa: EmpresaId;
  let servico: string;
  const EMAIL = "dono.pg29@a.test";

  beforeAll(async () => {
    s = await abrirAmbienteAcesso();
  });
  afterAll(async () => {
    await fecharAmbienteAcesso(s);
  });
  beforeEach(async () => {
    await limparBanco(s);
    empresa = await criarEmpresa(s.dono, "Salão da Ju");
    await prepararCifra(empresa);
    await contaComSenha(s.dono, {
      email: EMAIL,
      empresaId: empresa,
      papel: "dono",
      nome: "Dona Ju",
    });
    servico = await comoDono(s.dono, empresa, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO public.servicos (empresa_id, nome, duracao_min, preco_centavos, tipo_preco,
                                      cobrar_online)
         VALUES ($1, 'Corte', 30, 8000, 'fixo', true) RETURNING id`,
        [empresa],
      );
      return String(rows[0]?.id);
    });
  });

  it("PG29-W1 salvar com preço 0 desliga a cobrança: redireciona com a chave nova e mostra a frase", async () => {
    const dono = novoNavegador(s.s);
    await entrarComSucesso(dono, EMAIL);
    const r = await postarLogado(dono, `/painel/servicos/${servico}`, {
      nome: "Corte",
      descricao: "",
      duracao: "30",
      preco: "0",
    });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`/painel/servicos/${servico}?ok=servico_salvo_sem_cobranca`);
    const tela = await obter(dono, String(r.headers.location));
    expect(tela.body).toContain(FRASE_SERVICO_SEM_COBRANCA);
  });

  it("PG29-W2 salvar com preço 90 (segue ligada): a frase de hoje, sem a da cobrança", async () => {
    const dono = novoNavegador(s.s);
    await entrarComSucesso(dono, EMAIL);
    const r = await postarLogado(dono, `/painel/servicos/${servico}`, {
      nome: "Corte",
      descricao: "",
      duracao: "30",
      preco: "90",
    });
    expect(r.headers.location).toBe(`/painel/servicos/${servico}?ok=servico_salvo`);
    const tela = await obter(dono, String(r.headers.location));
    expect(tela.body).toContain("Serviço salvo.");
    expect(tela.body).not.toContain("cobrança online deste serviço foi desligada");
  });
});

describe("PG29 web: a tela de Regras de orçamento avisa quando desliga a cobrança", () => {
  let a2: AmbienteOrcWeb;
  let c: Awaited<ReturnType<typeof recomecarOrcWeb>>;
  const BASE = "/painel/orcamentos";

  beforeAll(async () => {
    a2 = await abrirAmbienteOrcWeb();
  });
  afterAll(async () => {
    await fecharAmbienteOrcWeb(a2);
  });
  beforeEach(async () => {
    c = await recomecarOrcWeb(a2);
    await comoDonoAtor(a2.w.db.dono, c.emp, a2.w.db.ator, (cl) =>
      cl.query(
        "UPDATE public.servicos SET tipo_preco = 'fixo', preco_centavos = 8000, cobrar_online = true WHERE id = $1",
        [c.orcMundo.corte],
      ),
    );
  });

  it("PG29-W3 regras que tiram o serviço do preço fixo: redireciona com a chave nova e mostra a frase", async () => {
    const dono = await comoDonoDaA(a2);
    const corte = c.orcMundo.corte;
    const r = await postarLogado(dono, `${BASE}/regras/servico/${corte}`, {
      tipo_preco: "a_partir_de",
      desconto: "",
      perguntas: "",
    });
    expect(r.statusCode).toBe(303);
    expect(String(r.headers.location).split("#")[0]).toBe(
      `${BASE}/regras?ok=servico_sem_cobranca&s=${corte}`,
    );
    const tela = await obter(dono, String(r.headers.location).split("#")[0] ?? "");
    expect(tela.body).toContain(FRASE_REGRAS_SEM_COBRANCA);
  });

  it("PG29-W4 regras que seguem fixo: a frase de hoje, sem a da cobrança", async () => {
    const dono = await comoDonoDaA(a2);
    const corte = c.orcMundo.corte;
    const r = await postarLogado(dono, `${BASE}/regras/servico/${corte}`, {
      tipo_preco: "fixo",
      desconto: "",
      perguntas: "",
    });
    expect(String(r.headers.location).split("#")[0]).toBe(`${BASE}/regras?ok=servico&s=${corte}`);
    const tela = await obter(dono, String(r.headers.location).split("#")[0] ?? "");
    expect(tela.body).toContain("Regras do serviço guardadas.");
    expect(tela.body).not.toContain("cobrança online deste serviço foi desligada");
  });
});

// ---------------------------------------------------------------------------------------------
// Domínio puro: o campo da cobrança nos itens (sem banco)
// ---------------------------------------------------------------------------------------------

describe("PG29 dominio: cobrarOnline nos itens", () => {
  const comCobranca = itemPreco(
    "00000000-0000-4000-8000-0000000000aa",
    { precoCentavos: 8000, cobrarOnline: true },
    { precoCentavos: 9000, cobrarOnline: false },
  );

  it("PG29-D1 nenhum tipo de mudança aceita cobrarOnline no item (só o sistema o acrescenta)", () => {
    for (const tipo of TIPOS_MUDANCA) {
      expect(tipoAceitaItens(tipo, [comCobranca]), tipo).toBe(false);
    }
  });

  it("PG29-D2 mexe em dinheiro: o item que só liga ou desliga a cobrança conta como dinheiro", () => {
    const soCobranca = itemPreco(
      "00000000-0000-4000-8000-0000000000aa",
      { cobrarOnline: true },
      { cobrarOnline: false },
    );
    expect(mexeEmDinheiro([soCobranca])).toBe(true);
    expect(
      mexeEmDinheiro([
        itemPreco("00000000-0000-4000-8000-0000000000aa", { nome: "Corte" }, { nome: "Corte 2" }),
      ]),
    ).toBe(false);
  });

  it("PG29-D3 a lista lê o item de desligamento gravado e o texto é ligada e desligada", () => {
    const lido = lerItens([comCobranca]);
    expect(lido).not.toBeNull();
    expect(descreverItens(lido ?? [])).toEqual([
      { rotulo: "Corte: preço", antes: "R$ 80,00", depois: "R$ 90,00" },
      { rotulo: "Corte: cobrança na reserva", antes: "ligada", depois: "desligada" },
    ]);
  });
});
