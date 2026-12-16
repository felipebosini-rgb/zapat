import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cancelar, criarBloqueio, marcar, remarcar } from "../src/db/agenda.ts";
import { acharOuCriarCliente } from "../src/db/clientes.ts";

import {
  type Ambiente,
  abrirAmbiente,
  abrirTransacaoApp,
  comoDonoAtor,
  diaDeHoje,
  esperarBloqueioPor,
  fecharAmbiente,
  limparTudo,
  paresSobrepostos,
  pidDe,
  sp,
} from "./ajudantes/agenda.ts";
import {
  agendamentosDe,
  clientesDe,
  fone,
  gestoesDe,
  type LinkDeTeste,
  linkDe,
  type MundoLink,
  mundoLink,
  tokenNovo,
} from "./ajudantes/link-marcacao.ts";

// As funções de src/db que usam o pool padrão (cancelar e criar compromisso do painel) leem o
// tamanho dele na primeira consulta.
process.env.DB_POOL_MAX = "30";

let a: Ambiente;
let link: LinkDeTeste;
let m: MundoLink;

beforeAll(async () => {
  // O pool do ambiente é o do link: 10 marcações simultâneas precisam de 10 conexões de verdade.
  a = await abrirAmbiente(16);
  link = linkDe(a);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
  m = await mundoLink(a);
});

const NOME = "Maria da Silva";

const marcarLink = (hora: string, telefone: string, token = tokenNovo(), dia = diaDeHoje(3)) =>
  link.marcarPeloLink(
    m.empresa,
    {
      servicoId: m.servico,
      profissionalId: m.profissional,
      inicio: sp(dia, hora),
      nome: NOME,
      telefone,
    },
    token,
  );

describe("MC1. dez marcações simultâneas no mesmo horário, telefones diferentes", () => {
  it("exatamente uma marca; as outras nove recusam e não deixam cadastro de cliente", async () => {
    const rs = await Promise.all(
      Array.from({ length: 10 }, (_, i) => marcarLink("10:00", fone(i + 1))),
    );
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(rs.filter((r) => !r.ok)).toHaveLength(9);
    for (const r of rs.filter((x) => !x.ok)) {
      expect(Object.keys(r)).toEqual(["ok"]);
    }
    expect(await agendamentosDe(a, m.empresa)).toHaveLength(1);
    expect(await gestoesDe(a, m.empresa)).toHaveLength(1);
    // Só quem marcou virou cliente: a recusa desfez o cadastro dos outros nove.
    expect(await clientesDe(a, m.empresa)).toHaveLength(1);
    expect(await paresSobrepostos(a, m.empresa)).toBe(0);
  });
});

describe("MC2. cinco simultâneas do mesmo telefone (já cadastrado), horários diferentes", () => {
  it("exatamente 2 marcam (o limite)", async () => {
    await acharOuCriarCliente(m.empresa, a.ator, { nome: "Cadastro", telefone: fone(1) });
    const horas = ["09:00", "10:00", "11:00", "14:00", "15:00"];
    const rs = await Promise.all(horas.map((h) => marcarLink(h, fone(1))));
    expect(rs.filter((r) => r.ok)).toHaveLength(2);
    const ags = await agendamentosDe(a, m.empresa);
    expect(ags.filter((x) => x.origem === "link" && x.status === "confirmado")).toHaveLength(2);
    expect(await clientesDe(a, m.empresa)).toHaveLength(1);
    expect(await paresSobrepostos(a, m.empresa)).toBe(0);
  });
});

describe("MC3. cinco simultâneas de telefone novo", () => {
  it("um cliente só e no máximo 2 agendamentos", async () => {
    const horas = ["09:00", "10:00", "11:00", "14:00", "15:00"];
    const rs = await Promise.all(horas.map((h) => marcarLink(h, "(11) 91000-0099")));
    expect(rs.filter((r) => r.ok)).toHaveLength(2);
    expect(await clientesDe(a, m.empresa)).toHaveLength(1);
    expect((await agendamentosDe(a, m.empresa)).length).toBeLessThanOrEqual(2);
    expect(await gestoesDe(a, m.empresa)).toHaveLength(2);
  });
});

describe("MC4. cancelar pelo link ao mesmo tempo que o painel", () => {
  for (const novoStatus of ["cancelado", "remarcado"] as const) {
    it(`o painel segura a linha (${novoStatus}): o link espera e responde ja_alterado`, async () => {
      const token = tokenNovo();
      expect((await marcarLink("10:00", fone(1), token)).ok).toBe(true);
      const [ag] = await agendamentosDe(a, m.empresa);
      const painel = await abrirTransacaoApp(m.empresa, a.ator);
      try {
        await painel.query("UPDATE public.agendamentos SET status = $2 WHERE id = $1", [
          ag?.id,
          novoStatus,
        ]);
        const doLink = link.cancelarPeloLink(m.empresa, token);
        // Prova de que o link realmente esbarrou na trava, em vez de rodar antes ou depois.
        await esperarBloqueioPor(a.dono, await pidDe(painel));
        await painel.query("COMMIT");
        expect(await doLink).toBe("ja_alterado");
      } finally {
        await painel.query("ROLLBACK").catch(() => undefined);
        await painel.end();
      }
      expect((await agendamentosDe(a, m.empresa))[0]?.status).toBe(novoStatus);
    });
  }

  it("simultâneos de verdade: um vence (ok) e o outro vê ja_alterado", async () => {
    for (let i = 0; i < 6; i++) {
      const token = tokenNovo();
      const hora = ["09:00", "10:00", "11:00", "14:00", "15:00", "16:00"][i] ?? "09:00";
      expect((await marcarLink(hora, fone(100 + i), token)).ok).toBe(true);
      const ag = (await agendamentosDe(a, m.empresa)).find(
        (x) => x.inicio.getTime() === sp(diaDeHoje(3), hora).getTime(),
      );
      const [doLink, doPainel] = await Promise.all([
        link.cancelarPeloLink(m.empresa, token),
        cancelar(m.empresa, a.ator, ag?.id ?? "", "painel"),
      ]);
      const venceu = [doLink === "ok", doPainel === "ok"].filter(Boolean).length;
      expect(venceu, `rodada ${i}: ${doLink} / ${doPainel}`).toBe(1);
      expect(doLink === "ok" ? doPainel : doLink).toBe("ja_alterado");
    }
  });
});

describe("MC5. marcar pelo link ao mesmo tempo que criar compromisso pessoal", () => {
  it("nunca há sobreposição: ou marca, ou o compromisso entra, nunca os dois", async () => {
    const horas = ["09:00", "10:00", "11:00", "14:00", "15:00", "16:00"];
    for (const [i, hora] of horas.entries()) {
      const dia = diaDeHoje(3);
      const inicio = sp(dia, hora);
      const [doLink, bloqueio] = await Promise.all([
        marcarLink(hora, fone(200 + i)),
        criarBloqueio(m.empresa, a.ator, {
          profissionalId: m.profissional,
          quando: { tipo: "instantes", inicio, fim: new Date(inicio.getTime() + 30 * 60_000) },
          titulo: "Dentista",
        }),
      ]);
      expect(doLink.ok !== bloqueio.ok, `rodada ${i} ${hora}`).toBe(true);
    }
    const sobrepostos = await comoDonoAtor(a.dono, m.empresa, a.ator, async (c) => {
      const { rows } = await c.query<{ n: number }>(
        `SELECT count(*)::int AS n
           FROM public.agendamentos x JOIN public.bloqueios b
             ON b.empresa_id = x.empresa_id AND b.profissional_id = x.profissional_id
          WHERE x.status = 'confirmado' AND x.periodo && b.periodo`,
      );
      return rows[0]?.n;
    });
    expect(sobrepostos).toBe(0);
    expect(await paresSobrepostos(a, m.empresa)).toBe(0);
  });
});

describe("MC6. duplo clique simultâneo (mesmo token)", () => {
  it("marcar: um agendamento só; todos respondem ok com o mesmo token e só um é o primeiro", async () => {
    const token = tokenNovo();
    const rs = await Promise.all(
      Array.from({ length: 3 }, () => marcarLink("10:00", fone(300), token)),
    );
    for (const r of rs) {
      expect(r).toMatchObject({ ok: true, token });
    }
    expect(rs.filter((r) => r.ok && !r.repetido)).toHaveLength(1);
    expect(rs.filter((r) => r.ok && r.repetido)).toHaveLength(2);
    expect(await agendamentosDe(a, m.empresa)).toHaveLength(1);
    expect(await gestoesDe(a, m.empresa)).toHaveLength(1);
    expect(await clientesDe(a, m.empresa)).toHaveLength(1);
  });

  it("marcar, várias rodadas com telefones diferentes: sempre um agendamento por rodada", async () => {
    const horas = ["09:00", "10:00", "11:00", "14:00", "15:00"];
    for (const [i, hora] of horas.entries()) {
      const token = tokenNovo();
      const rs = await Promise.all([
        marcarLink(hora, fone(400 + i), token),
        marcarLink(hora, fone(400 + i), token),
      ]);
      expect(
        rs.every((r) => r.ok),
        `rodada ${i}`,
      ).toBe(true);
      expect(
        rs.filter((r) => r.ok && !r.repetido),
        `rodada ${i}`,
      ).toHaveLength(1);
    }
    expect(await agendamentosDe(a, m.empresa)).toHaveLength(horas.length);
    expect(await gestoesDe(a, m.empresa)).toHaveLength(horas.length);
  });

  it("remarcar: um agendamento novo só; o segundo pedido também responde ok (repetido)", async () => {
    const antigo = tokenNovo();
    expect((await marcarLink("10:00", fone(1), antigo)).ok).toBe(true);
    const novo = tokenNovo();
    const destino = { profissionalId: m.profissional, inicio: sp(diaDeHoje(3), "15:00") };
    const rs = await Promise.all([
      link.remarcarPeloLink(m.empresa, antigo, destino, novo),
      link.remarcarPeloLink(m.empresa, antigo, destino, novo),
      link.remarcarPeloLink(m.empresa, antigo, destino, novo),
    ]);
    for (const r of rs) {
      expect(r).toMatchObject({ ok: true, token: novo });
    }
    expect(rs.filter((r) => r?.ok && !r.repetido)).toHaveLength(1);
    const ags = await agendamentosDe(a, m.empresa);
    expect(ags.map((x) => x.status)).toEqual(["remarcado", "confirmado"]);
    expect(await gestoesDe(a, m.empresa)).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------------------------
// MC7 a MC10. remarcação (e marcação) simultâneas com o mesmo destino ou o mesmo agendamento
// ---------------------------------------------------------------------------------------------

const RODADAS = 6;

/** Marca e devolve o token, falhando se recusar. */
async function marcarComToken(dia: string, hora: string, telefone: string): Promise<string> {
  const token = tokenNovo();
  const r = await marcarLink(hora, telefone, token, dia);
  if (!r.ok) {
    throw new Error(`marcação recusada em ${dia} ${hora}`);
  }
  return token;
}

const destinoLink = (dia: string, hora: string) => ({
  profissionalId: m.profissional,
  inicio: sp(dia, hora),
});

const estadoDe = async (token: string) =>
  (await link.gestaoPorToken(m.empresa, token, false))?.estado;

describe("MC7. dois clientes remarcando para o mesmo horário ao mesmo tempo", () => {
  it("um remarca, o outro recebe indisponivel e o agendamento dele segue confirmado, com o token válido", async () => {
    for (let i = 0; i < RODADAS; i++) {
      const dia = diaDeHoje(3 + i);
      const tokenA = await marcarComToken(dia, "09:00", fone(10 * i + 1));
      const tokenB = await marcarComToken(dia, "10:00", fone(10 * i + 2));
      const novoA = tokenNovo();
      const novoB = tokenNovo();
      const [ra, rb] = await Promise.all([
        link.remarcarPeloLink(m.empresa, tokenA, destinoLink(dia, "15:00"), novoA),
        link.remarcarPeloLink(m.empresa, tokenB, destinoLink(dia, "15:00"), novoB),
      ]);
      const rotulo = `rodada ${i}: ${JSON.stringify(ra)} / ${JSON.stringify(rb)}`;
      expect([ra?.ok, rb?.ok].filter(Boolean), rotulo).toHaveLength(1);
      const [vencedor, perdedor] =
        ra?.ok === true
          ? [
              { antigo: tokenA, novo: novoA },
              { antigo: tokenB, novo: novoB, r: rb },
            ]
          : [
              { antigo: tokenB, novo: novoB },
              { antigo: tokenA, novo: novoA, r: ra },
            ];
      expect(perdedor.r, rotulo).toEqual({ ok: false, motivo: "indisponivel" });

      // O perdedor continua com o agendamento confirmado e o token antigo ainda vale; o token novo
      // dele não existe (nada foi gravado).
      expect(await estadoDe(perdedor.antigo), rotulo).toBe("ativo");
      expect(await estadoDe(perdedor.novo), rotulo).toBeUndefined();
      expect(await estadoDe(vencedor.antigo), rotulo).toBe("remarcado");
      expect(await estadoDe(vencedor.novo), rotulo).toBe("ativo");
      // O perdedor pode tentar de novo, em outro horário.
      expect(
        await link.remarcarPeloLink(
          m.empresa,
          perdedor.antigo,
          destinoLink(dia, "16:00"),
          tokenNovo(),
        ),
        rotulo,
      ).toMatchObject({ ok: true });
    }
    const todos = await agendamentosDe(a, m.empresa);
    expect(todos.filter((x) => x.status === "remarcado")).toHaveLength(2 * RODADAS);
    expect(todos.filter((x) => x.status === "confirmado")).toHaveLength(2 * RODADAS);
    expect(await paresSobrepostos(a, m.empresa)).toBe(0);
    expect(await gestoesDe(a, m.empresa)).toHaveLength(4 * RODADAS);
  });
});

describe("MC8. remarcar pelo link e remarcar pelo painel o mesmo agendamento", () => {
  it("sem deadlock: um sucessor só; o outro recebe ja_alterado", async () => {
    for (let i = 0; i < RODADAS; i++) {
      const dia = diaDeHoje(3 + i);
      const token = await marcarComToken(dia, "09:00", fone(10 * i + 1));
      const original = (await agendamentosDe(a, m.empresa)).find(
        (x) => x.inicio.getTime() === sp(dia, "09:00").getTime(),
      );
      const novo = tokenNovo();
      const [doLink, doPainel] = await Promise.all([
        link.remarcarPeloLink(m.empresa, token, destinoLink(dia, "15:00"), novo),
        remarcar(m.empresa, a.ator, {
          agendamentoId: original?.id ?? "",
          novoInicio: sp(dia, "16:00"),
        }),
      ]);
      const rotulo = `rodada ${i}: ${JSON.stringify(doLink)} / ${JSON.stringify(doPainel)}`;
      expect([doLink?.ok === true, doPainel.ok].filter(Boolean), rotulo).toHaveLength(1);
      if (doLink?.ok === true) {
        expect(doPainel, rotulo).toEqual({ ok: false, motivo: "ja_alterado" });
        expect(await estadoDe(novo), rotulo).toBe("ativo");
      } else {
        expect(doLink, rotulo).toEqual({ ok: false, motivo: "ja_alterado" });
        expect(await estadoDe(novo), rotulo).toBeUndefined();
      }
      expect(await estadoDe(token), rotulo).toBe("remarcado");
      const doDia = (await agendamentosDe(a, m.empresa)).filter(
        (x) =>
          x.inicio.getTime() >= sp(dia, "00:00").getTime() &&
          x.inicio.getTime() < sp(dia, "23:59").getTime(),
      );
      expect(doDia.map((x) => x.status).sort(), rotulo).toEqual(["confirmado", "remarcado"]);
      const sucessores = doDia.filter((x) => x.remarcado_de_id === original?.id);
      expect(sucessores, rotulo).toHaveLength(1);
      // Painel ou link, o sucessor mantém cliente e origem do original.
      expect(sucessores[0], rotulo).toMatchObject({
        origem: "link",
        cliente_id: original?.cliente_id,
      });
    }
    expect(await paresSobrepostos(a, m.empresa)).toBe(0);
  });
});

describe("MC9. remarcar pelo link e marcar pelo link no mesmo profissional e horário", () => {
  it("um só fica com o horário; o perdedor não deixa cadastro nem agendamento pela metade", async () => {
    for (let i = 0; i < RODADAS; i++) {
      const dia = diaDeHoje(3 + i);
      const tokenA = await marcarComToken(dia, "09:00", fone(10 * i + 1));
      const clientesAntes = (await clientesDe(a, m.empresa)).length;
      const novoA = tokenNovo();
      const tokenC = tokenNovo();
      const [remarcou, marcou] = await Promise.all([
        link.remarcarPeloLink(m.empresa, tokenA, destinoLink(dia, "15:00"), novoA),
        marcarLink("15:00", fone(10 * i + 3), tokenC, dia),
      ]);
      const rotulo = `rodada ${i}: ${JSON.stringify(remarcou)} / ${JSON.stringify(marcou)}`;
      expect([remarcou?.ok === true, marcou.ok].filter(Boolean), rotulo).toHaveLength(1);
      const as15 = (await agendamentosDe(a, m.empresa)).filter(
        (x) => x.status === "confirmado" && x.inicio.getTime() === sp(dia, "15:00").getTime(),
      );
      expect(as15, rotulo).toHaveLength(1);
      if (remarcou?.ok === true) {
        expect(marcou, rotulo).toEqual({ ok: false });
        expect(await estadoDe(tokenA), rotulo).toBe("remarcado");
        expect(await estadoDe(novoA), rotulo).toBe("ativo");
        expect(await estadoDe(tokenC), rotulo).toBeUndefined();
        // Quem perdeu não virou cliente.
        expect(await clientesDe(a, m.empresa), rotulo).toHaveLength(clientesAntes);
      } else {
        expect(remarcou, rotulo).toEqual({ ok: false, motivo: "indisponivel" });
        expect(await estadoDe(tokenA), rotulo).toBe("ativo");
        expect(await estadoDe(novoA), rotulo).toBeUndefined();
        expect(await estadoDe(tokenC), rotulo).toBe("ativo");
        expect(await clientesDe(a, m.empresa), rotulo).toHaveLength(clientesAntes + 1);
      }
    }
    expect(await paresSobrepostos(a, m.empresa)).toBe(0);
  });
});

describe("MC10. marcar pelo link e marcar pelo painel no mesmo horário", () => {
  it("um só marca; quem perde recebe recusa (nunca erro) e não deixa cadastro pela metade", async () => {
    for (let i = 0; i < RODADAS; i++) {
      const dia = diaDeHoje(3 + i);
      const clientesAntes = (await clientesDe(a, m.empresa)).length;
      const token = tokenNovo();
      const [doLink, doPainel] = await Promise.all([
        marcarLink("15:00", fone(10 * i + 1), token, dia),
        marcar(m.empresa, a.ator, {
          profissionalId: m.profissional,
          servicoId: m.servico,
          inicio: sp(dia, "15:00"),
          clienteNome: "Pelo Painel",
        }),
      ]);
      const rotulo = `rodada ${i}: ${JSON.stringify(doLink)} / ${JSON.stringify(doPainel)}`;
      expect([doLink.ok, doPainel.ok].filter(Boolean), rotulo).toHaveLength(1);
      const as15 = (await agendamentosDe(a, m.empresa)).filter(
        (x) => x.status === "confirmado" && x.inicio.getTime() === sp(dia, "15:00").getTime(),
      );
      expect(as15, rotulo).toHaveLength(1);
      if (doLink.ok) {
        expect(as15[0]?.origem, rotulo).toBe("link");
        expect(await estadoDe(token), rotulo).toBe("ativo");
        expect(await clientesDe(a, m.empresa), rotulo).toHaveLength(clientesAntes + 1);
      } else {
        expect(doLink, rotulo).toEqual({ ok: false });
        expect(as15[0]?.origem, rotulo).toBe("painel");
        expect(await estadoDe(token), rotulo).toBeUndefined();
        expect(await clientesDe(a, m.empresa), rotulo).toHaveLength(clientesAntes);
      }
    }
    expect(await paresSobrepostos(a, m.empresa)).toBe(0);
  });
});
