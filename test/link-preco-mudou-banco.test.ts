import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { obterCofre } from "../src/db/chaves.ts";
import { criarLinkMarcacao, type VistoNaPagina } from "../src/db/link-marcacao.ts";
import { LIMITE_FUTUROS_LINK_POR_TELEFONE } from "../src/dominio/agenda.ts";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  semearProfissional,
  semearServico,
  sp,
} from "./ajudantes/agenda.ts";
import {
  fone,
  type LinkDeTeste,
  linkDe,
  semearAgendamentoDoLink,
  tokenNovo,
} from "./ajudantes/link-marcacao.ts";
import { cobrarOnline, donoQuery, type Mundo, mundoPagamento } from "./ajudantes/pagamento.ts";
import { contar } from "./ajudantes/secretaria.ts";

/**
 * Preço muda na confirmação, conferência DENTRO do banco: a condição que a página mostrou é comparada
 * na transação, antes de qualquer consulta do telefone, e de novo depois da trava do profissional.
 * Banco de verdade, conexões de verdade. As condições dos casos são escritas à mão.
 */

let a: Ambiente;
let link: LinkDeTeste;

beforeAll(async () => {
  a = await abrirAmbiente(16);
  link = linkDe(a, undefined, true);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const DIA = diaDeHoje(5);

/** Quatro tabelas que a marcação grava: o que "nada foi gravado" quer dizer. */
async function gravado(empresa: Mundo["empresa"]): Promise<number[]> {
  const contagens: number[] = [];
  // Uma consulta de cada vez: a conexão do dono não aceita duas ao mesmo tempo.
  for (const t of ["agendamentos", "clientes", "cobrancas", "agendamentos_gestao"]) {
    contagens.push(await contar(a, empresa, t));
  }
  return contagens;
}

const NADA = [0, 0, 0, 0];

/** Muda o preço do serviço como a aplicação faz (o ator é o da empresa de teste). */
async function mudarPreco(m: Mundo, servico: string, centavos: number): Promise<void> {
  await a.comEmpresa(
    m.empresa,
    (tx) =>
      tx.query("UPDATE public.servicos SET preco_centavos = $2 WHERE id = $1", [servico, centavos]),
    { atorId: a.ator },
  );
}

/** Liga ou desliga a cobrança online do serviço como a aplicação faz. */
async function mudarCobranca(m: Mundo, servico: string, cobra: boolean): Promise<void> {
  await a.comEmpresa(
    m.empresa,
    (tx) =>
      tx.query("UPDATE public.servicos SET cobrar_online = $2 WHERE id = $1", [servico, cobra]),
    { atorId: a.ator },
  );
}

/** Marcação pelo link do Corte (serviço pago) às 10:00, com a condição dada. */
function marcarCorte(
  m: Mundo,
  o: {
    condicao: string;
    telefone?: number;
    token?: string;
    inicio?: Date;
    mostrarPrecos?: boolean;
  },
) {
  const visto: VistoNaPagina = { condicao: o.condicao, mostrarPrecos: o.mostrarPrecos ?? false };
  return link.marcarPeloLink(
    m.empresa,
    {
      servicoId: m.servicoPago,
      profissionalId: m.profissional,
      inicio: o.inicio ?? sp(DIA, "10:00"),
      nome: "Maria da Silva",
      telefone: fone(o.telefone ?? 1),
    },
    o.token ?? tokenNovo(),
    visto,
  );
}

/** Espera até `n` operações (pids distintos) ficarem presas em alguma trava. */
async function esperarPresas(n: number): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    const { rows } = await a.dono.query<{ n: number }>(
      "SELECT count(DISTINCT pid)::int AS n FROM pg_locks WHERE NOT granted",
    );
    if ((rows[0]?.n ?? 0) >= n) {
      return;
    }
    await new Promise((x) => setTimeout(x, 10));
  }
  throw new Error(`nenhuma espera de ${n} operações na trava`);
}

describe("B1 a B3. a condição muda antes da gravação", () => {
  it("B1. Corte com 8000-online e preço 9000 no banco: condicao_mudou, nada gravado", async () => {
    const m = await mundoPagamento(a);
    await mudarPreco(m, m.servicoPago, 9000);
    const r = await marcarCorte(m, { condicao: "8000-online" });
    expect(r).toStrictEqual({ ok: false, motivo: "condicao_mudou" });
    expect(await gravado(m.empresa)).toStrictEqual(NADA);
  });

  it("B2. segue: o mesmo token com 9000-online reserva a 9000, com cobrança de 9000", async () => {
    const m = await mundoPagamento(a);
    await mudarPreco(m, m.servicoPago, 9000);
    const token = tokenNovo();
    const r = await marcarCorte(m, { condicao: "9000-online", token });
    expect(r).toMatchObject({ ok: true, repetido: false });
    const ags = await donoQuery<{ status: string; preco_centavos: number }>(
      a,
      "SELECT status, preco_centavos FROM public.agendamentos",
      [],
      m.empresa,
    );
    expect(ags).toStrictEqual([{ status: "proposto", preco_centavos: 9000 }]);
    const cobs = await donoQuery<{ valor_centavos: number }>(
      a,
      "SELECT valor_centavos FROM public.cobrancas",
      [],
      m.empresa,
    );
    expect(cobs).toStrictEqual([{ valor_centavos: 9000 }]);
  });

  it("B3 (T6). reserva feita a 8000; preço vira 9000; o mesmo token com 8000-online: repetido, 1 agendamento de 8000", async () => {
    const m = await mundoPagamento(a);
    const token = tokenNovo();
    const primeira = await marcarCorte(m, { condicao: "8000-online", token });
    expect(primeira).toMatchObject({ ok: true, repetido: false });
    await mudarPreco(m, m.servicoPago, 9000);
    const gemeo = await marcarCorte(m, { condicao: "8000-online", token });
    expect(gemeo).toMatchObject({ ok: true, repetido: true });
    const ags = await donoQuery<{ preco_centavos: number }>(
      a,
      "SELECT preco_centavos FROM public.agendamentos",
      [],
      m.empresa,
    );
    expect(ags).toStrictEqual([{ preco_centavos: 8000 }]);
  });
});

describe("B4 e B5. a espera nas travas não deixa a condição velha passar", () => {
  it("B4 (T5). o profissional travado; o preço muda enquanto a marcação espera: condicao_mudou, nada gravado", async () => {
    const m = await mundoPagamento(a);
    await a.dono.query("BEGIN");
    let r: Awaited<ReturnType<typeof marcarCorte>>;
    try {
      await a.dono.query(
        "SELECT set_config('app.empresa_id', $1, true), set_config('app.ator_id', $2, true)",
        [m.empresa, a.ator],
      );
      await a.dono.query("SELECT 1 FROM public.profissionais WHERE id = $1 FOR UPDATE", [
        m.profissional,
      ]);
      // A marcação lê 8000 (1ª conferência passa) e espera a trava do profissional.
      const espera = marcarCorte(m, { condicao: "8000-online" });
      await esperarPresas(1);
      await mudarPreco(m, m.servicoPago, 9000);
      await a.dono.query("COMMIT");
      r = await espera;
    } catch (erro) {
      await a.dono.query("ROLLBACK");
      throw erro;
    }
    expect(r).toStrictEqual({ ok: false, motivo: "condicao_mudou" });
    expect(await gravado(m.empresa)).toStrictEqual(NADA);
  });

  it("B5 (T17). o clique gêmeo: o 1º grava a 8000 e para na inserção da gestão; o 2º espera a trava; repetido, 1 agendamento de 8000", async () => {
    const m = await mundoPagamento(a);
    const token = tokenNovo();
    await a.dono.query("BEGIN");
    let primeiro: Awaited<ReturnType<typeof marcarCorte>>;
    let gemeo: Awaited<ReturnType<typeof marcarCorte>>;
    try {
      await a.dono.query("LOCK TABLE public.agendamentos_gestao IN SHARE MODE");
      // Clique 1: passa as duas conferências com 8000 e para no INSERT da gestão (tabela travada).
      const clique1 = marcarCorte(m, { condicao: "8000-online", token });
      await esperarPresas(1);
      await mudarPreco(m, m.servicoPago, 9000);
      // Clique 2, mesmo token: a 1ª conferência vê 9000 e espera a trava do profissional.
      const clique2 = marcarCorte(m, { condicao: "8000-online", token });
      await esperarPresas(2);
      await a.dono.query("COMMIT");
      primeiro = await clique1;
      gemeo = await clique2;
    } catch (erro) {
      await a.dono.query("ROLLBACK");
      throw erro;
    }
    expect(primeiro).toMatchObject({ ok: true, repetido: false });
    expect(gemeo).toMatchObject({ ok: true, repetido: true });
    const ags = await donoQuery<{ preco_centavos: number }>(
      a,
      "SELECT preco_centavos FROM public.agendamentos",
      [],
      m.empresa,
    );
    expect(ags).toStrictEqual([{ preco_centavos: 8000 }]);
  });
});

describe("B6. a conferência vem antes do telefone", () => {
  it("B6 (T9). condição errada: o MESMO condicao_mudou para telefone novo e para telefone com 2 futuros; nenhum cliente criado. Com a certa, o telefone cheio recebe { ok:false }", async () => {
    const m = await mundoPagamento(a);
    // Telefone cheio: LIMITE futuros pelo link, com o serviço livre (não cobra), em horários distintos.
    const cheio = fone(7);
    for (let i = 0; i < LIMITE_FUTUROS_LINK_POR_TELEFONE; i += 1) {
      await semearAgendamentoDoLink(
        a,
        { empresa: m.empresa, servico: m.servicoLivre, profissional: m.profissional },
        {
          inicio: sp(DIA, `${String(14 + i).padStart(2, "0")}:00`),
          fim: sp(DIA, `${String(14 + i).padStart(2, "0")}:30`),
          telefone: cheio,
        },
      );
    }
    const clientesAntes = await contar(a, m.empresa, "clientes");

    const novoErrado = await marcarCorte(m, { condicao: "7000-online", telefone: 1 });
    const cheioErrado = await marcarCorte(m, { condicao: "7000-online", telefone: 7 });
    expect(novoErrado).toStrictEqual({ ok: false, motivo: "condicao_mudou" });
    expect(cheioErrado).toStrictEqual({ ok: false, motivo: "condicao_mudou" });
    expect(await contar(a, m.empresa, "clientes")).toBe(clientesAntes);

    const cheioCerto = await marcarCorte(m, { condicao: "8000-online", telefone: 7 });
    expect(cheioCerto).toStrictEqual({ ok: false });
  });
});

describe("B7. quem esquece o argumento é recusado no serviço que cobra", () => {
  it("B7 (T10). sem o 4º argumento, com cobrança disponível: Corte recusado por condicao_mudou; Barba marca", async () => {
    const m = await mundoPagamento(a);
    const semVisto = criarLinkMarcacao({
      comEmpresa: a.comEmpresa,
      cofre: obterCofre(),
      cobrancaDisponivel: true,
    });
    const corte = await semVisto.marcarPeloLink(
      m.empresa,
      {
        servicoId: m.servicoPago,
        profissionalId: m.profissional,
        inicio: sp(DIA, "10:00"),
        nome: "Maria da Silva",
        telefone: fone(1),
      },
      tokenNovo(),
    );
    expect(corte).toStrictEqual({ ok: false, motivo: "condicao_mudou" });
    const barba = await semVisto.marcarPeloLink(
      m.empresa,
      {
        servicoId: m.servicoLivre,
        profissionalId: m.profissional,
        inicio: sp(DIA, "11:00"),
        nome: "Maria da Silva",
        telefone: fone(2),
      },
      tokenNovo(),
    );
    expect(barba).toMatchObject({ ok: true, repetido: false });
  });
});

describe("B8. preço mostrado e serviço de preço fixo", () => {
  it("B8. Barba (5000, fixo, não cobra): com 5000-local e preços mostrados, marca; com '' e mostrados, condicao_mudou; com 5000-local e preços escondidos, condicao_mudou", async () => {
    const m = await mundoPagamento(a);
    const barba = (inicio: string, telefone: number, condicao: string, mostrar: boolean) =>
      link.marcarPeloLink(
        m.empresa,
        {
          servicoId: m.servicoLivre,
          profissionalId: m.profissional,
          inicio: sp(DIA, inicio),
          nome: "Cliente",
          telefone: fone(telefone),
        },
        tokenNovo(),
        { condicao, mostrarPrecos: mostrar },
      );
    expect(await barba("10:00", 1, "5000-local", true)).toMatchObject({
      ok: true,
      repetido: false,
    });
    expect(await barba("11:00", 2, "", true)).toStrictEqual({
      ok: false,
      motivo: "condicao_mudou",
    });
    expect(await barba("12:00", 3, "5000-local", false)).toStrictEqual({
      ok: false,
      motivo: "condicao_mudou",
    });
  });
});

describe("B9 a B12. recusas neutras e a comparação exata", () => {
  it("B9. Corte sem cobrança disponível no servidor, condição '' e preços escondidos: { ok:false } exato", async () => {
    const m = await mundoPagamento(a);
    const semCobranca = linkDe(a, undefined, false);
    const r = await semCobranca.marcarPeloLink(
      m.empresa,
      {
        servicoId: m.servicoPago,
        profissionalId: m.profissional,
        inicio: sp(DIA, "10:00"),
        nome: "Maria da Silva",
        telefone: fone(1),
      },
      tokenNovo(),
      { condicao: "", mostrarPrecos: false },
    );
    expect(r).toStrictEqual({ ok: false });
    expect(await gravado(m.empresa)).toStrictEqual(NADA);
  });

  it("B10. serviço inexistente, e serviço inativo, com qualquer condição: { ok:false } exato", async () => {
    const m = await mundoPagamento(a);
    const inativo = await semearServico(a, m.empresa, {
      nome: "Inativo",
      precoCentavos: 8000,
      ativo: false,
    });
    await cobrarOnline(a, m.empresa, inativo);
    const profInativo = await semearProfissional(a, m.empresa, {
      nome: "Lia",
      servicos: [inativo],
    });
    const existe = (servico: string, prof: string) =>
      link.marcarPeloLink(
        m.empresa,
        {
          servicoId: servico,
          profissionalId: prof,
          inicio: sp(DIA, "10:00"),
          nome: "Cliente",
          telefone: fone(1),
        },
        tokenNovo(),
        { condicao: "8000-online", mostrarPrecos: false },
      );
    expect(await existe(randomUUID(), m.profissional)).toStrictEqual({ ok: false });
    expect(await existe(inativo, profInativo)).toStrictEqual({ ok: false });
    expect(await gravado(m.empresa)).toStrictEqual(NADA);
  });

  it("B11. Corte com o profissional ocupado no horário, condição certa: { ok:false } exato", async () => {
    const m = await mundoPagamento(a);
    const primeira = await marcarCorte(m, { condicao: "8000-online", telefone: 1 });
    expect(primeira).toMatchObject({ ok: true });
    const ocupado = await marcarCorte(m, { condicao: "8000-online", telefone: 2 });
    expect(ocupado).toStrictEqual({ ok: false });
    expect(await contar(a, m.empresa, "agendamentos")).toBe(1);
  });

  it("B12. preço de 8000 para 8001 (um centavo): condicao_mudou", async () => {
    const m = await mundoPagamento(a);
    await mudarPreco(m, m.servicoPago, 8001);
    expect(await marcarCorte(m, { condicao: "8000-online" })).toStrictEqual({
      ok: false,
      motivo: "condicao_mudou",
    });
  });
});

describe("B13. o clique duplo perto da 2ª conferência", () => {
  it("B13. o 1º clique grava a 8000 e para na inserção da gestão; o 2º passa a 1ª conferência e espera a trava; o preço vira 9000 antes da 2ª: repetido, 1 agendamento de 8000", async () => {
    const m = await mundoPagamento(a);
    const token = tokenNovo();
    await a.dono.query("BEGIN");
    let primeiro: Awaited<ReturnType<typeof marcarCorte>>;
    let gemeo: Awaited<ReturnType<typeof marcarCorte>>;
    try {
      await a.dono.query("LOCK TABLE public.agendamentos_gestao IN SHARE MODE");
      const clique1 = marcarCorte(m, { condicao: "8000-online", token });
      await esperarPresas(1);
      const clique2 = marcarCorte(m, { condicao: "8000-online", token });
      await esperarPresas(2);
      await mudarPreco(m, m.servicoPago, 9000);
      await a.dono.query("COMMIT");
      primeiro = await clique1;
      gemeo = await clique2;
    } catch (erro) {
      await a.dono.query("ROLLBACK");
      throw erro;
    }
    expect(primeiro).toMatchObject({ ok: true, repetido: false });
    expect(gemeo).toMatchObject({ ok: true, repetido: true });
    const ags = await donoQuery<{ preco_centavos: number }>(
      a,
      "SELECT preco_centavos FROM public.agendamentos",
      [],
      m.empresa,
    );
    expect(ags).toStrictEqual([{ preco_centavos: 8000 }]);
  });
});

describe("B14. a cobrança que liga ou desliga durante a espera da trava", () => {
  it("B14a. Barba (não cobra), 5000-local com preços mostrados; a cobrança liga enquanto a marcação espera: condicao_mudou, nada gravado", async () => {
    const m = await mundoPagamento(a);
    await a.dono.query("BEGIN");
    let r: Awaited<ReturnType<typeof marcarCorte>>;
    try {
      await a.dono.query(
        "SELECT set_config('app.empresa_id', $1, true), set_config('app.ator_id', $2, true)",
        [m.empresa, a.ator],
      );
      await a.dono.query("SELECT 1 FROM public.profissionais WHERE id = $1 FOR UPDATE", [
        m.profissional,
      ]);
      const espera = link.marcarPeloLink(
        m.empresa,
        {
          servicoId: m.servicoLivre,
          profissionalId: m.profissional,
          inicio: sp(DIA, "10:00"),
          nome: "Maria da Silva",
          telefone: fone(1),
        },
        tokenNovo(),
        { condicao: "5000-local", mostrarPrecos: true },
      );
      await esperarPresas(1);
      await mudarCobranca(m, m.servicoLivre, true);
      await a.dono.query("COMMIT");
      r = await espera;
    } catch (erro) {
      await a.dono.query("ROLLBACK");
      throw erro;
    }
    expect(r).toStrictEqual({ ok: false, motivo: "condicao_mudou" });
    expect(await gravado(m.empresa)).toStrictEqual(NADA);
  });

  it("B14b. Corte (cobra), 8000-online com preços mostrados; a cobrança desliga enquanto a marcação espera: condicao_mudou, nada gravado", async () => {
    const m = await mundoPagamento(a);
    await a.dono.query("BEGIN");
    let r: Awaited<ReturnType<typeof marcarCorte>>;
    try {
      await a.dono.query(
        "SELECT set_config('app.empresa_id', $1, true), set_config('app.ator_id', $2, true)",
        [m.empresa, a.ator],
      );
      await a.dono.query("SELECT 1 FROM public.profissionais WHERE id = $1 FOR UPDATE", [
        m.profissional,
      ]);
      const espera = link.marcarPeloLink(
        m.empresa,
        {
          servicoId: m.servicoPago,
          profissionalId: m.profissional,
          inicio: sp(DIA, "10:00"),
          nome: "Maria da Silva",
          telefone: fone(1),
        },
        tokenNovo(),
        { condicao: "8000-online", mostrarPrecos: true },
      );
      await esperarPresas(1);
      await mudarCobranca(m, m.servicoPago, false);
      await a.dono.query("COMMIT");
      r = await espera;
    } catch (erro) {
      await a.dono.query("ROLLBACK");
      throw erro;
    }
    expect(r).toStrictEqual({ ok: false, motivo: "condicao_mudou" });
    expect(await gravado(m.empresa)).toStrictEqual(NADA);
  });
});
