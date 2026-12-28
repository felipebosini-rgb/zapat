import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  alterarServico,
  criarServico,
  type DadosServico,
  lerServico,
  listarServicos,
  type PedidoDeCobranca,
} from "../src/db/configuracao.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import type { AmbienteMp } from "../src/dominio/pagamento.ts";
import {
  type Ambiente,
  abrirAmbiente,
  abrirTransacaoApp,
  comoDonoAtor,
  esperarBloqueioPor,
  fecharAmbiente,
  limparTudo,
  pidDe,
} from "./ajudantes/agenda.ts";
import {
  ligarConexao,
  type Mundo,
  mundoPagamento,
  type OpcoesConexao,
} from "./ajudantes/pagamento.ts";
import {
  logCapturado,
  mpFalsoDeProducao,
  pagamentoOnlineDeTeste,
} from "./ajudantes/pagamento-online.ts";

/**
 * B2a, PR D, etapa 1: a regra no servidor. Passar de desligado para cobrar ao reservar exige, na
 * mesma transação, conta ligada do ambiente, preço fixo e valor acima de zero; quem já cobra não
 * passa pela conta, e um salvamento sem o pedido mantém o que está gravado. Banco real, pelo app.
 * "P" é o pedido de cobrar no ambiente de produção (o padrão do mundo de teste).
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

const P = (ambiente: AmbienteMp | null = "producao"): PedidoDeCobranca => ({
  cobrar: true,
  ambiente,
});
const NAO_COBRAR: PedidoDeCobranca = { cobrar: false, ambiente: "producao" };

function dados(precoCentavos: number, nome = "Corte"): DadosServico {
  return { nome, descricao: null, duracaoMin: 30, precoCentavos };
}

/** Lê a linha inteira do serviço como dono da empresa (FORCE RLS: sem a empresa, volta vazio). */
async function linha(empresa: EmpresaId, id: string): Promise<Record<string, unknown>> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query<Record<string, unknown>>(
      "SELECT * FROM public.servicos WHERE id = $1",
      [id],
    );
    const l = rows[0];
    if (l === undefined) {
      throw new Error("serviço sumiu no teste");
    }
    return l;
  });
}

async function cobra(empresa: EmpresaId, id: string): Promise<boolean> {
  return (await linha(empresa, id)).cobrar_online === true;
}

async function auditoriaDo(empresa: EmpresaId, id: string): Promise<number> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM public.auditoria WHERE tabela = 'servicos' AND registro_id = $1",
      [id],
    );
    return rows[0]?.n ?? 0;
  });
}

async function quantosServicos(empresa: EmpresaId): Promise<number> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query<{ n: number }>("SELECT count(*)::int AS n FROM public.servicos");
    return rows[0]?.n ?? 0;
  });
}

/** O que uma gravação recusada não pode mudar: a linha inteira e as auditorias dela. */
async function foto(empresa: EmpresaId, id: string) {
  return { linha: await linha(empresa, id), auditoria: await auditoriaDo(empresa, id) };
}

async function definirTipo(
  empresa: EmpresaId,
  id: string,
  tipo: "a_partir_de" | "sob_orcamento",
): Promise<void> {
  await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query("UPDATE public.servicos SET tipo_preco = $2 WHERE id = $1", [id, tipo]),
  );
}

interface CasoSemConta {
  readonly nome: string;
  /** "ligada" = o mundo padrão (conta de produção ligada); null = sem conexão; ou o que ligar. */
  readonly conexao: "ligada" | null | OpcoesConexao;
  readonly ambiente: AmbienteMp | null;
}

/** Os jeitos de não haver conta para cobrar: a conta some, para, ou é de outro ambiente. */
const SEM_CONTA: readonly CasoSemConta[] = [
  { nome: "sem conexão", conexao: null, ambiente: "producao" },
  { nome: "conexão sem acesso", conexao: { estado: "sem_acesso" }, ambiente: "producao" },
  { nome: "conexão encerrando", conexao: { estado: "encerrando" }, ambiente: "producao" },
  { nome: "conexão desligada", conexao: { estado: "desligada" }, ambiente: "producao" },
  {
    nome: "conexão ligada de ambiente teste",
    conexao: { ambiente: "teste" },
    ambiente: "producao",
  },
  { nome: "conta ligada, pedido sem ambiente", conexao: "ligada", ambiente: null },
];

async function mundoSemConta(caso: CasoSemConta): Promise<Mundo> {
  if (caso.conexao === "ligada") {
    return mundoPagamento(a);
  }
  const m = await mundoPagamento(a, { conexao: false });
  if (caso.conexao !== null) {
    await ligarConexao(a, m.empresa, caso.conexao);
  }
  return m;
}

describe("B2a PR D etapa 1: o serviço passa a cobrar só com conta, preço fixo e valor acima de zero", () => {
  it("S1 conta ligada: Barba (não cobra) passa a cobrar com P", async () => {
    const m = await mundoPagamento(a);
    expect(await alterarServico(m.empresa, a.ator, m.servicoLivre, dados(5000, "Barba"), P())).toBe(
      "ok",
    );
    expect(await cobra(m.empresa, m.servicoLivre)).toBe(true);
  });

  it("S2 conta ligada: serviço novo de 8000 centavos nasce cobrando com P", async () => {
    const m = await mundoPagamento(a);
    const r = await criarServico(m.empresa, a.ator, dados(8000, "Massagem"), P());
    expect(r.ok).toBe(true);
    if (!r.ok) {
      throw new Error("criação recusada");
    }
    expect(await cobra(m.empresa, r.id)).toBe(true);
  });

  it("S2c sem pedido, ou com cobrar false, o serviço novo nasce sem cobrar, sem olhar a conta", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const semPedido = await criarServico(m.empresa, a.ator, dados(8000, "Massagem"));
    const naoCobra = await criarServico(m.empresa, a.ator, dados(8000, "Limpeza"), NAO_COBRAR);
    expect(semPedido.ok).toBe(true);
    expect(naoCobra.ok).toBe(true);
    if (!semPedido.ok || !naoCobra.ok) {
      throw new Error("criação recusada");
    }
    expect(await cobra(m.empresa, semPedido.id)).toBe(false);
    expect(await cobra(m.empresa, naoCobra.id)).toBe(false);
  });

  it("S2b conta ligada de ambiente teste e pedido de teste: passa a cobrar", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    await ligarConexao(a, m.empresa, { ambiente: "teste" });
    expect(
      await alterarServico(m.empresa, a.ator, m.servicoLivre, dados(5000, "Barba"), P("teste")),
    ).toBe("ok");
    expect(await cobra(m.empresa, m.servicoLivre)).toBe(true);
  });

  it.each(SEM_CONTA)(
    "S3 sem conta ($nome): alterar com P recusa e nada é gravado",
    async (caso) => {
      const m = await mundoSemConta(caso);
      const antes = await foto(m.empresa, m.servicoLivre);
      expect(
        await alterarServico(
          m.empresa,
          a.ator,
          m.servicoLivre,
          dados(5000, "Barba"),
          P(caso.ambiente),
        ),
      ).toBe("sem_conta");
      expect(await foto(m.empresa, m.servicoLivre)).toEqual(antes);
    },
  );

  it.each(SEM_CONTA)(
    "S4 sem conta ($nome): criar com P recusa e não cria serviço",
    async (caso) => {
      const m = await mundoSemConta(caso);
      const antes = await quantosServicos(m.empresa);
      expect(
        await criarServico(m.empresa, a.ator, dados(8000, "Massagem"), P(caso.ambiente)),
      ).toEqual({ ok: false, motivo: "sem_conta" });
      expect(await quantosServicos(m.empresa)).toBe(antes);
    },
  );

  it("S5 conta ligada, preço 0 com P: alterar e criar recusam com preco_zero", async () => {
    const m = await mundoPagamento(a);
    const antes = await foto(m.empresa, m.servicoLivre);
    expect(await alterarServico(m.empresa, a.ator, m.servicoLivre, dados(0, "Barba"), P())).toBe(
      "preco_zero",
    );
    expect(await foto(m.empresa, m.servicoLivre)).toEqual(antes);

    const servicos = await quantosServicos(m.empresa);
    expect(await criarServico(m.empresa, a.ator, dados(0, "Massagem"), P())).toEqual({
      ok: false,
      motivo: "preco_zero",
    });
    expect(await quantosServicos(m.empresa)).toBe(servicos);
  });

  it("S6 conta ligada, preço de 1 centavo com P: alterar e criar são aceitos", async () => {
    const m = await mundoPagamento(a);
    expect(await alterarServico(m.empresa, a.ator, m.servicoLivre, dados(1, "Barba"), P())).toBe(
      "ok",
    );
    expect(await cobra(m.empresa, m.servicoLivre)).toBe(true);
    const r = await criarServico(m.empresa, a.ator, dados(1, "Massagem"), P());
    expect(r.ok).toBe(true);
    if (!r.ok) {
      throw new Error("criação recusada");
    }
    expect(await cobra(m.empresa, r.id)).toBe(true);
  });

  it.each(["a_partir_de", "sob_orcamento"] as const)(
    "S7 conta ligada, Barba %s com P: preco_nao_fixo e nada gravado",
    async (tipo) => {
      const m = await mundoPagamento(a);
      await definirTipo(m.empresa, m.servicoLivre, tipo);
      const antes = await foto(m.empresa, m.servicoLivre);
      expect(
        await alterarServico(m.empresa, a.ator, m.servicoLivre, dados(5000, "Barba"), P()),
      ).toBe("preco_nao_fixo");
      expect(await foto(m.empresa, m.servicoLivre)).toEqual(antes);
    },
  );

  it("S8 sem conta e preço 0: sem_conta (a conta vem antes do valor)", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const antes = await foto(m.empresa, m.servicoLivre);
    expect(await alterarServico(m.empresa, a.ator, m.servicoLivre, dados(0, "Barba"), P())).toBe(
      "sem_conta",
    );
    expect(await foto(m.empresa, m.servicoLivre)).toEqual(antes);
    expect(await criarServico(m.empresa, a.ator, dados(0, "Massagem"), P())).toEqual({
      ok: false,
      motivo: "sem_conta",
    });
  });

  it("S8b sem conta e tipo a_partir_de: sem_conta (a conta vem antes do tipo)", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    await definirTipo(m.empresa, m.servicoLivre, "a_partir_de");
    const antes = await foto(m.empresa, m.servicoLivre);
    expect(await alterarServico(m.empresa, a.ator, m.servicoLivre, dados(5000, "Barba"), P())).toBe(
      "sem_conta",
    );
    expect(await foto(m.empresa, m.servicoLivre)).toEqual(antes);
  });

  it("S9 conta ligada, a_partir_de e preço 0: preco_nao_fixo (o tipo vem antes do valor)", async () => {
    const m = await mundoPagamento(a);
    await definirTipo(m.empresa, m.servicoLivre, "a_partir_de");
    const antes = await foto(m.empresa, m.servicoLivre);
    expect(await alterarServico(m.empresa, a.ator, m.servicoLivre, dados(0, "Barba"), P())).toBe(
      "preco_nao_fixo",
    );
    expect(await foto(m.empresa, m.servicoLivre)).toEqual(antes);
  });

  it("S10 sem pedido: o que já cobra segue cobrando e o que não cobra segue não cobrando", async () => {
    const m = await mundoPagamento(a);
    expect(
      await alterarServico(m.empresa, a.ator, m.servicoPago, dados(8000, "Corte Premium")),
    ).toBe("ok");
    expect(
      await alterarServico(m.empresa, a.ator, m.servicoLivre, dados(5000, "Barba Completa")),
    ).toBe("ok");
    expect(await cobra(m.empresa, m.servicoPago)).toBe(true);
    expect(await cobra(m.empresa, m.servicoLivre)).toBe(false);
    expect((await linha(m.empresa, m.servicoPago)).nome).toBe("Corte Premium");
    expect((await linha(m.empresa, m.servicoLivre)).nome).toBe("Barba Completa");
  });

  it.each([
    ["com conta de produção", P()],
    ["com pedido sem ambiente", P(null)],
  ])(
    "S11 sem conexão, Corte que já cobra muda só o nome (%s): ok e continua cobrando",
    async (_, pedido) => {
      const m = await mundoPagamento(a, { conexao: false });
      expect(
        await alterarServico(
          m.empresa,
          a.ator,
          m.servicoPago,
          dados(8000, "Corte Premium"),
          pedido,
        ),
      ).toBe("ok");
      expect(await cobra(m.empresa, m.servicoPago)).toBe(true);
      expect((await linha(m.empresa, m.servicoPago)).nome).toBe("Corte Premium");
    },
  );

  it("S12 sem conexão, Corte com cobrar false: ok (não ok_cobranca_desligada) e desligado", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    expect(await alterarServico(m.empresa, a.ator, m.servicoPago, dados(8000), NAO_COBRAR)).toBe(
      "ok",
    );
    expect(await cobra(m.empresa, m.servicoPago)).toBe(false);
  });

  it("S13 sem conexão, Corte com cobrar true e preço 0: ok_cobranca_desligada, desligado, preço 0", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    expect(await alterarServico(m.empresa, a.ator, m.servicoPago, dados(0), P())).toBe(
      "ok_cobranca_desligada",
    );
    expect(await cobra(m.empresa, m.servicoPago)).toBe(false);
    expect((await linha(m.empresa, m.servicoPago)).preco_centavos).toBe(0);
  });

  it("S14 Corte com cobrar false e preço 0: ok e desligado (quem escolhe não recebe o aviso)", async () => {
    const m = await mundoPagamento(a);
    expect(await alterarServico(m.empresa, a.ator, m.servicoPago, dados(0), NAO_COBRAR)).toBe("ok");
    expect(await cobra(m.empresa, m.servicoPago)).toBe(false);
  });

  it("S15 sem conexão, desliga; ligar de novo sem conta é recusado; com a conta, passa", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    expect(await alterarServico(m.empresa, a.ator, m.servicoPago, dados(8000), NAO_COBRAR)).toBe(
      "ok",
    );
    expect(await alterarServico(m.empresa, a.ator, m.servicoPago, dados(8000), P())).toBe(
      "sem_conta",
    );
    expect(await cobra(m.empresa, m.servicoPago)).toBe(false);

    await ligarConexao(a, m.empresa, {});
    expect(await alterarServico(m.empresa, a.ator, m.servicoPago, dados(8000), P())).toBe("ok");
    expect(await cobra(m.empresa, m.servicoPago)).toBe(true);
  });

  it("S16 conta ligada só na empresa B: o serviço (sem cobrança) da empresa A é recusado", async () => {
    const empresaA = await mundoPagamento(a, { conexao: false });
    await mundoPagamento(a);
    const antes = await foto(empresaA.empresa, empresaA.servicoLivre);
    expect(
      await alterarServico(
        empresaA.empresa,
        a.ator,
        empresaA.servicoLivre,
        dados(5000, "Barba"),
        P(),
      ),
    ).toBe("sem_conta");
    expect(await foto(empresaA.empresa, empresaA.servicoLivre)).toEqual(antes);
  });

  it("S17 id de serviço da empresa A chamado pela empresa B com P: nao_encontrado, A igual", async () => {
    const empresaA = await mundoPagamento(a, { conexao: false });
    const empresaB = await mundoPagamento(a);
    const antes = await foto(empresaA.empresa, empresaA.servicoPago);
    // Nome próprio: o da empresa B já teria dado nome_repetido antes de chegar ao id.
    expect(
      await alterarServico(
        empresaB.empresa,
        a.ator,
        empresaA.servicoPago,
        dados(8000, "Corte da A"),
        P(),
      ),
    ).toBe("nao_encontrado");
    expect(await foto(empresaA.empresa, empresaA.servicoPago)).toEqual(antes);
  });

  it("S18 corrida: a conta cai com a linha travada; o alterar espera e recusa sem gravar", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const porta = await abrirTransacaoApp(m.empresa, a.ator);
    let pedido: Promise<unknown> | undefined;
    try {
      // A outra operação desliga o Corte (a conta caiu) e segura a linha sem terminar.
      await porta.query("UPDATE public.servicos SET cobrar_online = false WHERE id = $1", [
        m.servicoPago,
      ]);
      const pidPorta = await pidDe(porta);
      pedido = alterarServico(m.empresa, a.ator, m.servicoPago, dados(8000, "Corte"), P());
      await esperarBloqueioPor(a.dono, pidPorta);
    } finally {
      await porta.query("COMMIT");
      await porta.end();
    }
    // Lido depois da trava: o Corte já não cobra, então a passagem é recusada pela conta.
    expect(await pedido).toBe("sem_conta");
    expect(await cobra(m.empresa, m.servicoPago)).toBe(false);
  });

  it("S19 lerServico e listarServicos trazem cobrarOnline e tipoPreco certos", async () => {
    const m = await mundoPagamento(a);
    await definirTipo(m.empresa, m.servicoLivre, "a_partir_de");
    expect(await lerServico(m.empresa, m.servicoPago)).toMatchObject({
      cobrarOnline: true,
      tipoPreco: "fixo",
    });
    expect(await lerServico(m.empresa, m.servicoLivre)).toMatchObject({
      cobrarOnline: false,
      tipoPreco: "a_partir_de",
    });
    const lista = await listarServicos(m.empresa);
    expect(lista.find((s) => s.id === m.servicoPago)).toMatchObject({
      cobrarOnline: true,
      tipoPreco: "fixo",
    });
    expect(lista.find((s) => s.id === m.servicoLivre)).toMatchObject({
      cobrarOnline: false,
      tipoPreco: "a_partir_de",
    });
  });

  it("S20 fachada: `ambiente` é o pedido ao montar, em teste e em produção", () => {
    const mp = mpFalsoDeProducao();
    expect(
      pagamentoOnlineDeTeste(a, mp, logCapturado(), undefined, undefined, "teste").ambiente,
    ).toBe("teste");
    expect(
      pagamentoOnlineDeTeste(a, mp, logCapturado(), undefined, undefined, "producao").ambiente,
    ).toBe("producao");
  });
});
