import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarPagamentos } from "../src/db/pagamentos.ts";
import { criarPlataforma } from "../src/db/plataforma.ts";
import { ATOR_PAGAMENTO, ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import { aplicarGuardas } from "../src/secretaria/guardas-saida.ts";
import { criarLimiteIp } from "../src/web/limite-ip.ts";
import {
  type Ambiente,
  abrirAmbiente,
  cifradoDeTeste,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import { semearLink } from "./ajudantes/link.ts";
import { fone, permitirMarcar } from "./ajudantes/link-marcacao.ts";
import { urlGestao } from "./ajudantes/link-web.ts";
import { apagarPasta, type Orcamentos, orcamentosDe, vencerPrazo } from "./ajudantes/orcamentos.ts";
import {
  confirmarComPagamento,
  DIA,
  donoQuery,
  expirarPeloPagamento,
  inserirPagamento,
  type Mundo,
  mundoPagamento,
  type PropostaComOrcamento,
  semearOrcamentoAceito,
  semearPropostaComOrcamento,
  semearReserva,
  vencida,
} from "./ajudantes/pagamento.ts";
import { ctxDe, secretariaDe, vezDe } from "./ajudantes/secretaria.ts";
import { criarServidorDeTeste, obter, type ServidorDeTeste } from "./ajudantes/web.ts";

/**
 * O orçamento que volta, do lado da secretária e da página do link (fatia C1, etapa 1): o que o
 * cliente vê e o que o modelo pode repetir quando a reserva devolveu o desconto, e os três textos do
 * motivo novo na gestão. O banco e as travas estão em `orcamento-devolvido-banco.test.ts`.
 */

const SEM_LIMITE = () => criarLimiteIp({ maximo: 1_000_000 });
const VALOR_COM_DESCONTO = 6400;

let a: Ambiente;
let s: ReturnType<typeof secretariaDe>;
let orc: Orcamentos;
let web: ServidorDeTeste;

beforeAll(async () => {
  a = await abrirAmbiente(16);
  s = secretariaDe(a);
  orc = await orcamentosDe(a);
  web = await criarServidorDeTeste({
    plataforma: criarPlataforma(a.pool),
    limiteLink: SEM_LIMITE(),
    limiteMarcacaoLink: SEM_LIMITE(),
  });
});
afterAll(async () => {
  await web.fechar();
  await apagarPasta(orc);
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
  web.logs.linhas.length = 0;
  web.cookies.definir("x", "y");
});

const pagamentos = () => criarPagamentos({ comEmpresa: a.comEmpresa });

/** Lê como dono, com o contexto da empresa (a RLS vale até para o dono). */
const ler = <T extends Record<string, unknown>>(
  empresa: Mundo["empresa"],
  sql: string,
  params: unknown[] = [],
): Promise<T[]> => donoQuery<T>(a, sql, params, empresa);

const livre = async (empresa: Mundo["empresa"], orcamentoId: string): Promise<boolean> =>
  (
    await ler<{ v: boolean }>(empresa, "SELECT app.orcamento_livre($1::uuid) AS v", [orcamentoId])
  )[0]?.v === true;

/** A linha do orçamento como a secretária lista para o cliente (`orcamentosDoCliente`). */
async function linhaDo(conv: PropostaComOrcamento["conversa"], orcamentoId: string) {
  const lista = await orc.sec.orcamentosDoCliente(ctxDe(conv));
  return lista.find((l) => l.id === orcamentoId);
}

/** Cancela como a secretária grava (o ator dela no UPDATE): a devolução tem de acontecer igual. */
async function cancelarComoSecretaria(m: Mundo, agendamentoId: string): Promise<void> {
  await a.comEmpresa(
    m.empresa,
    (tx) =>
      tx.query("UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1", [
        agendamentoId,
      ]),
    { atorId: ATOR_SECRETARIA },
  );
}

describe("OD-1. cancelar como a secretária solta o orçamento", () => {
  it("cancelado pela secretária: a proposta recebe a data de devolução e o orçamento fica livre", async () => {
    const m = await mundoPagamento(a);
    const r = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
    });
    await cancelarComoSecretaria(m, r.agendamentoId);
    const [prop] = await ler<{ l: Date | null }>(
      m.empresa,
      "SELECT orcamento_liberado_em AS l FROM public.propostas_agendamento WHERE id = $1",
      [r.propostaId],
    );
    expect(prop?.l).not.toBeNull();
    expect(await livre(m.empresa, r.orcamentoId)).toBe(true);
  });
});

describe("OD-2. devolvido e vencido: a secretária não promete o desconto", () => {
  it("aparece como vencido, sem valor e sem uso; fora dos valores liberados; sem novidade de aceito", async () => {
    const m = await mundoPagamento(a);
    const r = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
    });
    await expirarPeloPagamento(a, m, r.agendamentoId);
    await vencerPrazo(a, m.empresa, r.orcamentoId, 5);

    const linha = await linhaDo(r.conversa, r.orcamentoId);
    expect(linha?.estado).toBe("vencido");
    expect(linha?.usado).toBe(false);
    expect(linha?.valorCentavos).toBeNull();

    const sem = await orc.sec.orcamentosDoCliente(ctxDe(r.conversa), { naoUsado: true });
    expect(sem.map((l) => l.id)).not.toContain(r.orcamentoId);
    const vencidos = await orc.sec.orcamentosDoCliente(ctxDe(r.conversa), { estado: "vencido" });
    expect(vencidos.map((l) => l.id)).toContain(r.orcamentoId);

    const liberados = await orc.sec.valoresLiberados(ctxDe(r.conversa));
    expect(liberados.valoresCentavos).not.toContain(VALOR_COM_DESCONTO);

    expect(await orc.sec.novidadesParaOModelo(ctxDe(r.conversa), null)).toEqual([]);
  });
});

describe("OD-3. aceito nunca usado, com o prazo passado: como hoje", () => {
  it("segue aceito, livre, com o valor liberado e na lista de novidades", async () => {
    const m = await mundoPagamento(a);
    const o = await semearOrcamentoAceito(a, m, { telefone: fone(1) });
    await vencerPrazo(a, m.empresa, o.orcamentoId, 5);
    const conv = o.conversa;

    const linha = await linhaDo(conv, o.orcamentoId);
    expect(linha?.estado).toBe("aceito");
    expect(linha?.usado).toBe(false);
    expect(linha?.valorCentavos).toBe(VALOR_COM_DESCONTO);
    expect(await livre(m.empresa, o.orcamentoId)).toBe(true);
    expect((await orc.sec.valoresLiberados(ctxDe(conv))).valoresCentavos).toContain(
      VALOR_COM_DESCONTO,
    );
    expect(await orc.sec.novidadesParaOModelo(ctxDe(conv), null)).toHaveLength(1);
  });
});

describe("OD-4. em uso num atendimento marcado: o valor continua dito", () => {
  it("usado, com o valor liberado, mesmo com o prazo passado", async () => {
    const m = await mundoPagamento(a);
    const r = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
    });
    await confirmarComPagamento(a, m, r);
    await vencerPrazo(a, m.empresa, r.orcamentoId, 5);

    const linha = await linhaDo(r.conversa, r.orcamentoId);
    expect(linha?.estado).toBe("aceito");
    expect(linha?.usado).toBe(true);
    const valores = (await orc.sec.valoresLiberados(ctxDe(r.conversa))).valoresCentavos;
    expect(valores).toContain(VALOR_COM_DESCONTO);
    expect(await livre(m.empresa, r.orcamentoId)).toBe(false);

    // C1-22: a frase com o valor passa na guarda de saída, com preços desligados, pelo valor liberado;
    // sem ele, a mesma frase é barrada.
    const frase = "Fica por R$ 64,00 com o desconto, para este atendimento.";
    const entrada = {
      texto: frase,
      informarPrecos: false,
      precosCentavos: [],
      resumoDaProposta: null,
    };
    expect(aplicarGuardas({ ...entrada, valoresLiberadosCentavos: valores }).ok).toBe(true);
    expect(aplicarGuardas({ ...entrada, valoresLiberadosCentavos: [] }).ok).toBe(false);
  });
});

describe("OD-15. a proposta nova só usa o desconto que está livre", () => {
  /** Proposta de marcar o serviço livre (sem cobrança) pela secretária, na conversa do orçamento. */
  const propor = async (conv: Parameters<typeof ctxDe>[0], m: Mundo, hora: string) => {
    const r = await s.agenda.proporMarcacao(
      ctxDe(conv),
      await vezDe(s, conv),
      {
        servicoId: m.servicoLivre,
        profissionalId: m.profissional,
        inicio: sp(DIA, hora),
        nomeCliente: "Maria da Silva",
      },
      1,
    );
    if (!r.ok) {
      throw new Error(`proposta recusada: ${r.motivo}`);
    }
    return r.propostaId;
  };

  const precoDaProposta = async (empresa: Mundo["empresa"], propostaId: string) =>
    (
      await ler<{ preco: number }>(
        empresa,
        "SELECT preco_centavos AS preco FROM public.propostas_agendamento WHERE id = $1",
        [propostaId],
      )
    )[0]?.preco;

  it("orçamento livre: a proposta sai com o desconto", async () => {
    const m = await mundoPagamento(a);
    const o = await semearOrcamentoAceito(a, m, { telefone: fone(3), servico: "livre" });
    const id = await propor(o.conversa, m, "11:00");
    expect(await precoDaProposta(m.empresa, id)).toBe(4000);
  });

  it("orçamento em uso num atendimento marcado: a proposta nova sai a preço cheio", async () => {
    const m = await mundoPagamento(a);
    const o = await semearOrcamentoAceito(a, m, { telefone: fone(1), servico: "livre" });
    // Atendimento já marcado com o desconto (confirmado, de serviço que não cobra online).
    await a.comEmpresa(
      m.empresa,
      async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO public.agendamentos
             (empresa_id, profissional_id, servico_id, periodo, status, cliente_nome,
              preco_centavos, origem, cliente_id)
           VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), 'confirmado',
                   $6, 4000, 'secretaria', $7)
           RETURNING id`,
          [
            m.empresa,
            m.profissional,
            m.servicoLivre,
            sp(DIA, "09:00"),
            sp(DIA, "09:30"),
            cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", "Maria da Silva"),
            o.clienteId,
          ],
        );
        await tx.query(
          `INSERT INTO public.propostas_agendamento
             (empresa_id, conversa_id, tipo, servico_id, profissional_id, inicio, duracao_min,
              preco_centavos, cliente_nome, seq_mensagem_cliente, estado, agendamento_id,
              resolvida_em, orcamento_id)
           VALUES ($1, $2, 'marcar', $3, $4, $5, 30, 4000, $6, 1, 'confirmada', $7, now(), $8)`,
          [
            m.empresa,
            o.conversa.id,
            m.servicoLivre,
            m.profissional,
            sp(DIA, "09:00"),
            cifradoDeTeste(m.empresa, "propostas_agendamento.cliente_nome", "Maria da Silva"),
            rows[0]?.id ?? "",
            o.orcamentoId,
          ],
        );
      },
      { atorId: ATOR_SECRETARIA },
    );
    const id = await propor(o.conversa, m, "11:00");
    expect(await precoDaProposta(m.empresa, id)).toBe(5000);
  });
});

describe("OD-14. os três textos do motivo novo na página de gestão do link", () => {
  /** Mundo de serviço pago com o link ligado e a conta do MP ligada (como a página mostra). */
  async function mundoComLink(): Promise<Mundo & { readonly codigo: string }> {
    const m = await mundoPagamento(a);
    const codigo = await semearLink(a.dono, m.empresa);
    await permitirMarcar(a, m.empresa);
    return { ...m, codigo };
  }

  const TEXTOS = {
    pendente: "O desconto desta reserva já foi usado em outra. O valor será devolvido.",
    feita: "O valor pago foi devolvido.",
    falhou: "Não conseguimos devolver o valor ainda. Fale com o estabelecimento.",
  } as const;

  for (const estado of ["pendente", "feita", "falhou"] as const) {
    it(`motivo orcamento_usado, estado ${estado}: o texto exato na gestão`, async () => {
      const m = await mundoComLink();
      const r = await semearReserva(a, m, {
        inicio: sp(DIA, "10:00"),
        telefone: fone(9),
        ...vencida(),
      });
      expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("liberado");
      await a.comEmpresa(
        m.empresa,
        async (tx) => {
          const pagamentoId = await inserirPagamento(tx, m.empresa, r.cobrancaId, {
            destino: "devolver",
            situacao: "approved",
          });
          await tx.query(
            `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
             VALUES ($1, $2, 'orcamento_usado', 8000)`,
            [m.empresa, pagamentoId],
          );
          if (estado !== "pendente") {
            await tx.query("UPDATE public.devolucoes SET estado = $2 WHERE pagamento_id = $1", [
              pagamentoId,
              estado,
            ]);
          }
        },
        { atorId: ATOR_PAGAMENTO },
      );
      const pagina = await obter(web, urlGestao(m.codigo, r.token));
      expect(pagina.body).toContain(TEXTOS[estado]);
    });
  }
});
