import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarPlataforma } from "../src/db/plataforma.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import type { PagamentoOnline } from "../src/pagamento/online.ts";
import { criarLimiteIp } from "../src/web/limite-ip.ts";
import {
  contaComSenha,
  entrarComSucesso,
  novoNavegador,
  postarLogado,
} from "./ajudantes/acesso.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  inserirAgendamento,
  limparTudo,
  semearEmpresa,
  semearServico,
  sp,
} from "./ajudantes/agenda.ts";
import { fone, linkDe, tokenNovo } from "./ajudantes/link-marcacao.ts";
import { cobrarOnline, donoQuery, type Mundo, mundoPagamento } from "./ajudantes/pagamento.ts";
import {
  falsoComEscolha,
  ligarComChave,
  logCapturado,
  mpFalsoDeProducao,
  pagamentoOnlineDeTeste,
  pecasDePagamento,
} from "./ajudantes/pagamento-online.ts";
import { criarServidorDeTeste, obter, type ServidorDeTeste } from "./ajudantes/web.ts";

/**
 * B2a, PR D, etapa 2: o aviso da cobrança ao reservar no Início. Conta parada com serviço que cobra
 * (com o link para o dono), renovação recusada (com a data no fuso da empresa), e nada nos outros
 * casos. O administrador atuando não recebe o link. Banco real; o Mercado Pago é o falso.
 */

let a: Ambiente;
const URL_BASE = "https://painel.teste";

beforeAll(async () => {
  a = await abrirAmbiente(16);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

interface Tela {
  readonly s: ServidorDeTeste;
  readonly mp: ReturnType<typeof mpFalsoDeProducao>;
  readonly escolha: ReturnType<typeof falsoComEscolha>;
}

async function montar(
  o: { semPagamento?: boolean; pagamento?: (base: PagamentoOnline) => PagamentoOnline } = {},
): Promise<Tela> {
  const mp = mpFalsoDeProducao();
  const escolha = falsoComEscolha(mp);
  const base = pagamentoOnlineDeTeste(a, escolha.provedor, logCapturado(), undefined, URL_BASE);
  const pagamento =
    o.semPagamento === true ? null : o.pagamento === undefined ? base : o.pagamento(base);
  const s = await criarServidorDeTeste({
    plataforma: criarPlataforma(a.pool),
    pagamento,
    limiteLink: criarLimiteIp({ maximo: 1_000_000 }),
    limiteMarcacaoLink: criarLimiteIp({ maximo: 1_000_000 }),
  });
  return { s, mp, escolha };
}

async function logado(
  s: ServidorDeTeste,
  email: string,
  papel: "dono" | "funcionario" | "admin_axiordos",
  empresa?: EmpresaId,
): Promise<ServidorDeTeste> {
  await contaComSenha(a.dono, {
    email,
    papel,
    ...(empresa === undefined ? {} : { empresaId: empresa }),
    nome: email,
  });
  const navegador = novoNavegador(s);
  await entrarComSucesso(navegador, email);
  return navegador;
}

async function comoDono(empresa: EmpresaId, sql: string, valores: unknown[] = []): Promise<void> {
  await comoDonoAtor(a.dono, empresa, a.ator, (c) => c.query(sql, valores));
}

async function versaoDaChave(empresa: EmpresaId): Promise<number> {
  const linhas = await donoQuery<{ versao: number }>(
    a,
    "SELECT versao FROM public.mp_chaves",
    [],
    empresa,
  );
  return linhas[0]?.versao ?? 0;
}

/** A conta com chave cai (o Mercado Pago tira o acesso), como em `pagamento-tela`. */
async function cairConta(t: Tela, empresa: EmpresaId, conexaoId: string): Promise<void> {
  const versao = await versaoDaChave(empresa);
  await pecasDePagamento(a, t.mp, logCapturado()).conexoes.marcarSemAcesso(
    empresa,
    conexaoId,
    versao,
  );
}

/** Marca o serviço pelo link, com o cobrança disponível (como em `pagamento-marcar`). */
function marcarPeloLink(m: Mundo, servicoId: string) {
  return linkDe(a, undefined, true).marcarPeloLink(
    m.empresa,
    {
      servicoId,
      profissionalId: m.profissional,
      inicio: sp(diaDeHoje(3), "15:00"),
      nome: "Maria da Silva",
      telefone: fone(1),
    },
    tokenNovo(),
  );
}

const PARADA = "A conta do Mercado Pago está parada.";
const LINK_PAGAMENTO = 'href="/painel/pagamento"';
const LINK_ABRIR = '<a href="/painel/pagamento">Abrir Pagamento</a>';

/** O parágrafo de aviso (`ax-nota`) que contém o trecho, do início dele até o `</p>`. Vazio se não há. */
function paragrafoDo(corpo: string, trecho: string): string {
  const paragrafos = corpo
    .split('<p class="ax-nota">')
    .slice(1)
    .map((p) => p.split("</p>")[0] ?? "");
  return paragrafos.find((p) => p.includes(trecho)) ?? "";
}

/** Posições do aviso da conta parada e do aviso do financeiro ("... espera Recebido."), no HTML. */
function posicoesDosAvisos(corpo: string): { pagamento: number; financeiro: number } {
  return { pagamento: corpo.indexOf(PARADA), financeiro: corpo.indexOf("espera Recebido.") };
}

/**
 * Um atendimento confirmado que já começou hoje e ainda espera o "Recebido" do financeiro. O início
 * é o mais cedo entre 30 min atrás e a meia-noite no fuso da empresa, então nunca cai no dia de
 * amanhã. Horário de funcionamento aberto o dia todo, como o teste do financeiro.
 */
async function atendimentoQueEsperaRecebido(m: Mundo): Promise<void> {
  await comoDono(m.empresa, "DELETE FROM public.horarios_funcionamento WHERE empresa_id = $1", [
    m.empresa,
  ]);
  for (let dia = 0; dia <= 6; dia += 1) {
    await comoDono(
      m.empresa,
      "INSERT INTO public.horarios_funcionamento (empresa_id, dia_semana, inicio, fim) VALUES ($1, $2, '00:00', '23:59')",
      [m.empresa, dia],
    );
  }
  const [linha] = await donoQuery<{ ini: Date }>(
    a,
    `SELECT GREATEST((clock_timestamp() AT TIME ZONE e.fuso_horario)::date::timestamp AT TIME ZONE e.fuso_horario,
                     date_trunc('minute', clock_timestamp() - interval '30 minutes')) AS ini
       FROM public.empresas e WHERE e.id = $1`,
    [m.empresa],
    m.empresa,
  );
  const ini = linha?.ini ?? new Date();
  await inserirAgendamento(a, {
    empresa: m.empresa,
    profissional: m.profissional,
    servico: m.servicoPago,
    inicio: ini,
    fim: new Date(ini.getTime() + 10 * 60_000),
    cliente: "Maria da Silva",
    preco: 8000,
  });
}

describe("D6. conta parada com serviços que cobram", () => {
  it("D6. dois serviços pagos e a conta caída: aviso plural com o link; o link recusa; os dois seguem cobrando", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    await cobrarOnline(a, m.empresa, m.servicoLivre);
    const t = await montar();
    const { conexaoId } = await ligarComChave(a, t.mp, m.empresa, "111");
    await cairConta(t, m.empresa, conexaoId);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const inicio = await obter(dono, "/painel");
    expect(inicio.statusCode).toBe(200);
    expect(inicio.body).toContain(PARADA);
    expect(inicio.body).toContain(
      "2 serviços que cobram ao reservar não estão sendo marcados pelo link nem pela secretária.",
    );
    expect(inicio.body).toContain(LINK_PAGAMENTO);
    expect(inicio.body).toContain("Abrir Pagamento");

    const linhas = await donoQuery<{ cobrar_online: boolean }>(
      a,
      "SELECT cobrar_online FROM public.servicos WHERE ativo ORDER BY nome",
      [],
      m.empresa,
    );
    expect(linhas.map((l) => l.cobrar_online)).toEqual([true, true]);

    const recusado = await marcarPeloLink(m, m.servicoPago);
    expect(recusado).toEqual({ ok: false });
    await t.s.fechar();
  });

  it("D6b. um só serviço que cobra (e um desativado que cobra não conta): aviso no singular", async () => {
    const m = await mundoPagamento(a, { semCobrar: true, conexao: false });
    await cobrarOnline(a, m.empresa, m.servicoLivre);
    const extra = await semearServico(a, m.empresa, { nome: "Extra", ativo: false });
    await cobrarOnline(a, m.empresa, extra);
    const t = await montar();
    const { conexaoId } = await ligarComChave(a, t.mp, m.empresa, "111");
    await cairConta(t, m.empresa, conexaoId);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const inicio = await obter(dono, "/painel");
    expect(inicio.body).toContain(
      "1 serviço que cobra ao reservar não está sendo marcado pelo link nem pela secretária.",
    );
    expect(inicio.body).not.toContain("2 serviços");
    await t.s.fechar();
  });

  it("D7. religar a mesma conta: sem aviso, e o link volta a marcar", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    const { conexaoId } = await ligarComChave(a, t.mp, m.empresa, "111");
    await cairConta(t, m.empresa, conexaoId);
    await ligarComChave(a, t.mp, m.empresa, "111");
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const inicio = await obter(dono, "/painel");
    expect(inicio.body).not.toContain(PARADA);
    const marcado = await marcarPeloLink(m, m.servicoPago);
    expect(marcado.ok).toBe(true);
    await t.s.fechar();
  });
});

describe("D9. renovação recusada", () => {
  /** Conta 111 com chave, a renovação recusada e a validade em 2099 (dia 9 em São Paulo). */
  async function renovacaoRecusada(m: Mundo, t: Tela): Promise<void> {
    const { conexaoId } = await ligarComChave(a, t.mp, m.empresa, "111");
    await comoDono(
      m.empresa,
      "UPDATE public.mp_conexoes SET problema = 'renovacao_recusada' WHERE id = $1",
      [conexaoId],
    );
    await comoDono(
      m.empresa,
      "UPDATE public.mp_chaves SET expira_em = '2099-02-10T02:00:00Z' WHERE conexao_id = $1",
      [conexaoId],
    );
  }

  it("D9. com serviço que cobra: a data do fuso da empresa e o link para o dono", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    await renovacaoRecusada(m, t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const inicio = await obter(dono, "/painel");
    expect(inicio.body).toContain(
      "O Mercado Pago não renovou a ligação. Ligue a conta de novo antes de 09/02/2099 para não parar de cobrar.",
    );
    expect(paragrafoDo(inicio.body, "não renovou")).toContain(LINK_ABRIR);
    await t.s.fechar();
  });

  it("D9z. sem nenhum serviço que cobra: o aviso de renovação aparece mesmo assim, com o link no mesmo parágrafo", async () => {
    const m = await mundoPagamento(a, { semCobrar: true, conexao: false });
    const t = await montar();
    await renovacaoRecusada(m, t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const inicio = await obter(dono, "/painel");
    expect(inicio.body).toContain("O Mercado Pago não renovou a ligação.");
    expect(inicio.body).toContain("antes de 09/02/2099");
    expect(paragrafoDo(inicio.body, "não renovou")).toContain(LINK_ABRIR);
    await t.s.fechar();
  });

  it("D9n. a data sai no fuso da empresa: em Noronha (UTC-2) a validade de 02:00 UTC cai em 10/02/2099", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    await renovacaoRecusada(m, t);
    await comoDono(
      m.empresa,
      "UPDATE public.empresas SET fuso_horario = 'America/Noronha' WHERE id = $1",
      [m.empresa],
    );
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const inicio = await obter(dono, "/painel");
    expect(inicio.body).toContain("antes de 10/02/2099");
    expect(inicio.body).not.toContain("antes de 09/02/2099");
    await t.s.fechar();
  });

  it("D9c. conta ligada, sem problema, com serviço que cobra: nenhum aviso", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const inicio = await obter(dono, "/painel");
    expect(inicio.body).not.toContain("não renovou");
    expect(inicio.body).not.toContain(PARADA);
    expect(inicio.body).not.toContain("Abrir Pagamento");
    await t.s.fechar();
  });
});

describe("D10b. quem vê o aviso", () => {
  it("D10b. funcionário não vê; administrador atuando vê o texto, sem o link; a outra empresa não vê", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    const { conexaoId } = await ligarComChave(a, t.mp, m.empresa, "111");
    await cairConta(t, m.empresa, conexaoId);

    const func = await logado(t.s, "func@a.test", "funcionario", m.empresa);
    expect((await obter(func, "/painel")).body).not.toContain(PARADA);

    const admin = await logado(t.s, "admin@axiordos.test", "admin_axiordos");
    expect((await postarLogado(admin, "/admin/atuar", { empresa_id: m.empresa })).statusCode).toBe(
      303,
    );
    const painelAdmin = await obter(admin, "/painel");
    expect(painelAdmin.body).toContain(PARADA);
    expect(painelAdmin.body).toContain("O dono precisa ligar a conta.");
    expect(painelAdmin.body).not.toContain(LINK_PAGAMENTO);

    const empresaB = await semearEmpresa(a, { nome: "Oficina do Beto" });
    const donoB = await logado(t.s, "dono@b.test", "dono", empresaB);
    const painelB = await obter(donoB, "/painel");
    expect(painelB.body).not.toContain(PARADA);
    expect(painelB.body).not.toContain("não renovou");
    await t.s.fechar();
  });

  it("D10c. administrador atuando, com renovação recusada: o texto para o administrador, sem o link", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    const { conexaoId } = await ligarComChave(a, t.mp, m.empresa, "111");
    await comoDono(
      m.empresa,
      "UPDATE public.mp_conexoes SET problema = 'renovacao_recusada' WHERE id = $1",
      [conexaoId],
    );
    await comoDono(
      m.empresa,
      "UPDATE public.mp_chaves SET expira_em = '2099-02-10T02:00:00Z' WHERE conexao_id = $1",
      [conexaoId],
    );
    const admin = await logado(t.s, "admin@axiordos.test", "admin_axiordos");
    await postarLogado(admin, "/admin/atuar", { empresa_id: m.empresa });

    const painel = await obter(admin, "/painel");
    expect(painel.body).toContain(
      "O Mercado Pago não renovou a ligação. O dono precisa ligar a conta de novo antes de 09/02/2099 para não parar de cobrar.",
    );
    expect(painel.body).not.toContain(LINK_PAGAMENTO);
    await t.s.fechar();
  });
});

describe("D10d e D17b. ordem dos avisos e administrador sem a tela Pagamento", () => {
  it("D10d. dono e administrador com os dois avisos: o do pagamento vem antes do do financeiro", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    const { conexaoId } = await ligarComChave(a, t.mp, m.empresa, "111");
    await cairConta(t, m.empresa, conexaoId);
    await atendimentoQueEsperaRecebido(m);

    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const painelDono = posicoesDosAvisos((await obter(dono, "/painel")).body);
    expect(painelDono.pagamento).toBeGreaterThan(-1);
    expect(painelDono.financeiro).toBeGreaterThan(-1);
    expect(painelDono.pagamento).toBeLessThan(painelDono.financeiro);

    const admin = await logado(t.s, "admin@axiordos.test", "admin_axiordos");
    await postarLogado(admin, "/admin/atuar", { empresa_id: m.empresa });
    const painelAdmin = posicoesDosAvisos((await obter(admin, "/painel")).body);
    expect(painelAdmin.pagamento).toBeGreaterThan(-1);
    expect(painelAdmin.financeiro).toBeGreaterThan(-1);
    expect(painelAdmin.pagamento).toBeLessThan(painelAdmin.financeiro);
    await t.s.fechar();
  });

  it("D17b. administrador atuando sem a tela Pagamento: o aviso dos serviços, sem 'O dono precisa ligar a conta.'", async () => {
    const m = await mundoPagamento(a);
    const t = await montar({ semPagamento: true });
    const admin = await logado(t.s, "admin@axiordos.test", "admin_axiordos");
    await postarLogado(admin, "/admin/atuar", { empresa_id: m.empresa });

    const inicio = await obter(admin, "/painel");
    expect(inicio.body).toContain(PARADA);
    expect(inicio.body).toContain(
      "1 serviço que cobra ao reservar não está sendo marcado pelo link nem pela secretária.",
    );
    expect(inicio.body).not.toContain("O dono precisa ligar a conta.");
    await t.s.fechar();
  });
});

describe("D11, D17 e D18. os casos sem aviso e o que não pode derrubar o Início", () => {
  it("D11. nenhum serviço que cobra com a conta parada, e sem conta: nenhum aviso", async () => {
    const m = await mundoPagamento(a, { semCobrar: true, conexao: false });
    const t = await montar();
    const { conexaoId } = await ligarComChave(a, t.mp, m.empresa, "111");
    await cairConta(t, m.empresa, conexaoId);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    expect((await obter(dono, "/painel")).body).not.toContain(PARADA);
    await t.s.fechar();

    const semConta = await mundoPagamento(a, { semCobrar: true, conexao: false });
    const t2 = await montar();
    const dono2 = await logado(t2.s, "dono2@a.test", "dono", semConta.empresa);
    expect((await obter(dono2, "/painel")).body).not.toContain(PARADA);
    await t2.s.fechar();
  });

  it("D17. sem a tela Pagamento neste ambiente, com um serviço que cobra: o aviso sem link", async () => {
    const m = await mundoPagamento(a);
    const t = await montar({ semPagamento: true });
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const inicio = await obter(dono, "/painel");
    expect(inicio.body).toContain(
      "1 serviço que cobra ao reservar não está sendo marcado pelo link nem pela secretária.",
    );
    expect(inicio.body).not.toContain(LINK_PAGAMENTO);
    await t.s.fechar();
  });

  it("D18. a leitura da situação falha: o Início abre, sem aviso, e o log não traz a mensagem do erro", async () => {
    const m = await mundoPagamento(a);
    const t = await montar({
      pagamento: (base) => ({
        ...base,
        situacao: async () => {
          throw new Error("segredo do banco");
        },
      }),
    });
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const inicio = await obter(dono, "/painel");
    expect(inicio.statusCode).toBe(200);
    expect(inicio.body).not.toContain(PARADA);
    expect(inicio.body).not.toContain("não renovou");
    expect(inicio.body).toContain("/painel/servicos");
    const logs = t.s.logs.texto();
    expect(logs).toContain("aviso do pagamento indisponível");
    expect(logs).not.toContain("segredo");
    await t.s.fechar();
  });
});
