import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cancelar, marcar } from "../src/db/agenda.ts";
import type { Conversa } from "../src/db/secretaria-conversas.ts";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  paresSobrepostos,
  sp,
} from "./ajudantes/agenda.ts";
import {
  agendamentosDe,
  clientesDe,
  linkDe,
  type MundoLink,
  tokenNovo,
} from "./ajudantes/link-marcacao.ts";
import {
  abrirConversa,
  avisosDe,
  confirmar,
  contar,
  ctxDe,
  definirCota,
  inserirConversaDireta,
  lerComoDono,
  marcarPelaSecretaria,
  mundoSecretaria,
  proporOk,
  propostasDe,
  type Secretaria,
  secretariaDe,
  telefoneReal,
  vezDe,
} from "./ajudantes/secretaria.ts";

// As funções de src/db que usam o pool padrão (grade do dia, cancelar e marcar do painel) leem o
// tamanho dele na primeira consulta.
process.env.DB_POOL_MAX = "30";

let a: Ambiente;
let s: Secretaria;
let m: MundoLink;

beforeAll(async () => {
  // O pool do ambiente é o da secretária: 10 confirmações simultâneas precisam de 10 conexões.
  a = await abrirAmbiente(16);
  s = secretariaDe(a);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
  m = await mundoSecretaria(a);
});

const conversaDe = (n: number) =>
  abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(n) });

/** N conversas (telefones diferentes), cada uma com uma proposta aberta para o mesmo horário. */
async function propostasNoMesmoHorario(n: number, dia: string, hora: string) {
  const itens = [];
  for (let i = 1; i <= n; i++) {
    const conversa = await conversaDe(i);
    const { propostaId } = await proporOk(s, m, conversa, dia, hora, { nome: `Pessoa ${i}` });
    itens.push({ conversa, propostaId });
  }
  return itens;
}

describe("S6. dez confirmações simultâneas do mesmo horário: exatamente uma vence", () => {
  it("só um agendamento; os outros nove recebem 'indisponivel' e nenhum cadastro de cliente sobra", async () => {
    const dia = diaDeHoje(3);
    const itens = await propostasNoMesmoHorario(10, dia, "10:00");
    expect(await contar(a, m.empresa, "agendamentos")).toBe(0);
    const rs = await Promise.all(itens.map((i) => confirmar(s, i.conversa, i.propostaId)));
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    const perdedores = rs.filter((r) => !r.ok);
    expect(perdedores).toHaveLength(9);
    for (const r of perdedores) {
      expect(r).toEqual({ ok: false, motivo: "indisponivel" });
    }
    expect(await agendamentosDe(a, m.empresa)).toHaveLength(1);
    expect(await clientesDe(a, m.empresa)).toHaveLength(1);
    expect(await paresSobrepostos(a, m.empresa)).toBe(0);
    const estados = (await propostasDe(a, m.empresa)).map((p) => p.estado).sort();
    expect(estados).toEqual(["confirmada", ...Array(9).fill("indisponivel")].sort());
  });

  it("secretária contra o link no mesmo horário: um só agendamento, o do vencedor", async () => {
    const dia = diaDeHoje(3);
    const itens = await propostasNoMesmoHorario(4, dia, "10:00");
    const link = linkDe(a);
    const [rsSec, rsLink] = await Promise.all([
      Promise.all(itens.map((i) => confirmar(s, i.conversa, i.propostaId))),
      Promise.all(
        [11, 12, 13, 14].map((n) =>
          link.marcarPeloLink(
            m.empresa,
            {
              servicoId: m.servico,
              profissionalId: m.profissional,
              inicio: sp(dia, "10:00"),
              nome: "Do Link",
              telefone: telefoneReal(n),
            },
            tokenNovo(),
          ),
        ),
      ),
    ]);
    const vitorias = rsSec.filter((r) => r.ok).length + rsLink.filter((r) => r.ok).length;
    expect(vitorias).toBe(1);
    const ags = await agendamentosDe(a, m.empresa);
    expect(ags).toHaveLength(1);
    expect(["secretaria", "link"]).toContain(ags[0]?.origem);
    // Só quem ganhou virou cliente; ninguém mais deixou cadastro.
    expect(await clientesDe(a, m.empresa)).toHaveLength(1);
    expect(await paresSobrepostos(a, m.empresa)).toBe(0);
  });

  it("secretária contra o painel no mesmo horário: um só agendamento", async () => {
    const dia = diaDeHoje(3);
    const itens = await propostasNoMesmoHorario(4, dia, "11:00");
    const [rsSec, rsPainel] = await Promise.all([
      Promise.all(itens.map((i) => confirmar(s, i.conversa, i.propostaId))),
      Promise.all(
        [1, 2, 3, 4].map((n) =>
          marcar(m.empresa, a.ator, {
            profissionalId: m.profissional,
            servicoId: m.servico,
            inicio: sp(dia, "11:00"),
            clienteNome: `Painel ${n}`,
          }),
        ),
      ),
    ]);
    expect(rsSec.filter((r) => r.ok).length + rsPainel.filter((r) => r.ok).length).toBe(1);
    expect(await agendamentosDe(a, m.empresa)).toHaveLength(1);
    expect(await paresSobrepostos(a, m.empresa)).toBe(0);
    for (const r of rsSec.filter((x) => !x.ok)) {
      expect(r).toEqual({ ok: false, motivo: "indisponivel" });
    }
  });

  it("a mesma proposta confirmada cinco vezes ao mesmo tempo: um agendamento, uma gravação, quatro 'repetido'", async () => {
    const conversa = await conversaDe(1);
    const { propostaId } = await proporOk(s, m, conversa, diaDeHoje(3), "10:00");
    const rs = await Promise.all(
      Array.from({ length: 5 }, () => confirmar(s, conversa, propostaId)),
    );
    expect(rs.every((r) => r.ok)).toBe(true);
    expect(rs.filter((r) => r.ok && !r.repetido)).toHaveLength(1);
    expect(rs.filter((r) => r.ok && r.repetido)).toHaveLength(4);
    expect(new Set(rs.map((r) => (r.ok ? r.agendamentoId : ""))).size).toBe(1);
    expect(await contar(a, m.empresa, "agendamentos")).toBe(1);
    expect(await contar(a, m.empresa, "clientes")).toBe(1);
  });

  it("confirmar o cancelamento contra o painel cancelando o mesmo agendamento: um deles cancela, o outro vê 'já alterado'", async () => {
    const conversa = await conversaDe(1);
    const id = await marcarPelaSecretaria(s, m, conversa, diaDeHoje(5), "10:00");
    const p = await s.agenda.proporCancelamento(ctxDe(conversa), await vezDe(s, conversa), id, 2);
    if (!p.ok) {
      throw new Error("sem proposta");
    }
    const [doBot, doPainel] = await Promise.all([
      confirmar(s, conversa, p.propostaId),
      cancelar(m.empresa, a.ator, id),
    ]);
    expect((await agendamentosDe(a, m.empresa)).map((l) => l.status)).toEqual(["cancelado"]);
    const botCancelou = doBot.ok;
    const painelCancelou = doPainel === "ok";
    expect(botCancelou !== painelCancelou).toBe(true);
    if (!doBot.ok) {
      expect(doBot).toEqual({ ok: false, motivo: "ja_alterado" });
    } else {
      expect(doPainel).toBe("ja_alterado");
    }
  });

  it("remarcar contra um agendamento novo no destino: um deles fica com o horário, sem sobreposição", async () => {
    const conversa = await conversaDe(1);
    const id = await marcarPelaSecretaria(s, m, conversa, diaDeHoje(5), "10:00");
    const p = await s.agenda.proporRemarcacao(
      ctxDe(conversa),
      await vezDe(s, conversa),
      id,
      { inicio: sp(diaDeHoje(6), "15:00") },
      2,
    );
    if (!p.ok) {
      throw new Error("sem proposta");
    }
    const [doBot, doPainel] = await Promise.all([
      confirmar(s, conversa, p.propostaId),
      marcar(m.empresa, a.ator, {
        profissionalId: m.profissional,
        servicoId: m.servico,
        inicio: sp(diaDeHoje(6), "15:00"),
        clienteNome: "Painel",
      }),
    ]);
    expect(doBot.ok !== doPainel.ok).toBe(true);
    expect(await paresSobrepostos(a, m.empresa)).toBe(0);
    const ags = await agendamentosDe(a, m.empresa);
    if (doBot.ok) {
      expect(ags.map((l) => l.status).sort()).toEqual(["remarcado", "confirmado"].sort());
    } else {
      expect(doBot).toEqual({ ok: false, motivo: "indisponivel" });
      expect(ags.map((l) => l.status)).toEqual(["confirmado", "confirmado"]);
    }
  });
});

describe("S7. limite de 4 futuros por telefone, mesmo com confirmações simultâneas", () => {
  it("seis conversas do mesmo telefone (mesmo índice) confirmam juntas: exatamente quatro entram", async () => {
    const telefone = telefoneReal(1);
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) {
      ids.push(
        await inserirConversaDireta(a, m.empresa, {
          telefone,
          canal: "whatsapp",
          horasAtras: -(i + 1),
        }),
      );
    }
    const itens = [];
    for (const [i, id] of ids.entries()) {
      const conversa = await s.conversas.lerConversa(m.empresa, id);
      if (conversa === null) {
        throw new Error("sem conversa");
      }
      const { propostaId } = await proporOk(s, m, conversa, diaDeHoje(3 + i), "10:00");
      itens.push({ conversa, propostaId });
    }
    const rs = await Promise.all(itens.map((i) => confirmar(s, i.conversa, i.propostaId)));
    expect(rs.filter((r) => r.ok)).toHaveLength(4);
    for (const r of rs.filter((x) => !x.ok)) {
      expect(r).toEqual({ ok: false, motivo: "limite_agendamentos" });
    }
    expect(await contar(a, m.empresa, "agendamentos", "status = 'confirmado'")).toBe(4);
    expect(await contar(a, m.empresa, "clientes")).toBe(1);
  });
});

describe("S12/S13. conversas e mensagens simultâneas", () => {
  it("20 aberturas de telefones diferentes com cota 10: 10 excedentes e um aviso de cada tipo", async () => {
    await definirCota(a, m.empresa, 10);
    const rs = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        s.conversas.abrirOuAcharConversa({
          empresaId: m.empresa,
          canal: "whatsapp",
          telefone: telefoneReal(i + 1),
          modeloInicial: "claude-haiku-5-5",
          contextoEmpresa: "contexto",
          versaoPrompt: "v1",
        }),
      ),
    );
    expect(rs.every((r) => r.ok && r.criada)).toBe(true);
    const uso = await s.conversas.usoDoMes(m.empresa);
    expect(uso).toMatchObject({ conversasNaCota: 20, excedentes: 10 });
    expect((await avisosDe(a, m.empresa)).map((v) => v.tipo).sort()).toEqual([
      "cota_100",
      "cota_80",
    ]);
  });

  it("seis primeiras mensagens simultâneas do mesmo telefone abrem uma conversa só", async () => {
    const rs = await Promise.all(
      Array.from({ length: 6 }, () =>
        s.conversas.abrirOuAcharConversa({
          empresaId: m.empresa,
          canal: "whatsapp",
          telefone: telefoneReal(1),
          modeloInicial: "claude-haiku-5-5",
          contextoEmpresa: "contexto",
          versaoPrompt: "v1",
        }),
      ),
    );
    expect(rs.every((r) => r.ok)).toBe(true);
    expect(rs.filter((r) => r.ok && r.criada)).toHaveLength(1);
    expect(new Set(rs.map((r) => (r.ok ? r.conversa.id : ""))).size).toBe(1);
    expect(await contar(a, m.empresa, "conversas")).toBe(1);
  });

  it("20 mensagens simultâneas (10 do cliente e 10 da secretária) recebem seq 1 a 20, sem buraco nem repetição", async () => {
    const c = await conversaDe(1);
    const vez = await s.conversas.pegarVez(m.empresa, c.id);
    if (vez === null) {
      throw new Error("sem a vez");
    }
    const rs = await Promise.all([
      ...Array.from({ length: 10 }, (_, i) =>
        s.conversas.gravarMensagemCliente(m.empresa, c.id, `c${i}`),
      ),
      ...Array.from({ length: 10 }, (_, i) => s.conversas.gravarMensagemSecretaria(vez, `s${i}`)),
    ]);
    const seqs = rs.map((r) => ("ok" in r ? (r.ok ? r.seq : -1) : r.seq)).sort((x, y) => x - y);
    expect(seqs).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    const t = await s.conversas.transcricao(m.empresa, c.id);
    expect(t.map((x) => x.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it("histórico: 10 anexos simultâneos recebem seq 1 a 10", async () => {
    const c = await conversaDe(1);
    const vez = await s.conversas.pegarVez(m.empresa, c.id);
    if (vez === null) {
      throw new Error("sem a vez");
    }
    const rs = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        s.conversas.anexarHistorico(vez, i % 2 === 0 ? "user" : "assistant", [
          { type: "text", text: `b${i}` },
        ]),
      ),
    );
    expect(rs.map((r) => r.seq).sort((x, y) => x - y)).toEqual(
      Array.from({ length: 10 }, (_, i) => i + 1),
    );
    expect(await s.conversas.lerHistorico(m.empresa, c.id)).toHaveLength(10);
  });

  it("dez tentativas simultâneas de pegar a vez: só uma ganha", async () => {
    const c = await conversaDe(1);
    const rs = await Promise.all(
      Array.from({ length: 10 }, () => s.conversas.pegarVez(m.empresa, c.id)),
    );
    expect(rs.filter((v) => v !== null)).toHaveLength(1);
    const [turno] = await lerComoDono<{ turno_id: string }>(
      a,
      m.empresa,
      "SELECT turno_id FROM public.conversas WHERE id = $1",
      [c.id],
    );
    expect(rs.find((v) => v !== null)?.turnoId).toBe(turno?.turno_id);
  });

  it("cinco chamadas simultâneas ao dono: um aviso só, as outras veem 'já chamado'", async () => {
    const c = await conversaDe(1);
    const vez = await s.conversas.pegarVez(m.empresa, c.id);
    if (vez === null) {
      throw new Error("sem a vez");
    }
    const rs = await Promise.all(
      Array.from({ length: 5 }, () =>
        s.conversas.chamarDono(vez, { motivo: "desconto", resumo: "quer desconto" }),
      ),
    );
    expect(rs.filter((r) => r.ok && !r.jaChamado)).toHaveLength(1);
    expect(rs.filter((r) => r.ok && r.jaChamado)).toHaveLength(4);
    expect(await contar(a, m.empresa, "avisos_dono", "tipo = 'precisa_do_dono'")).toBe(1);
  });

  it("registros de custo simultâneos somam certo na conversa (sem perder nenhum)", async () => {
    const c = await conversaDe(1);
    const vez = await s.conversas.pegarVez(m.empresa, c.id);
    if (vez === null) {
      throw new Error("sem a vez");
    }
    await Promise.all(
      Array.from({ length: 12 }, () =>
        s.conversas.registrarChamada(vez, {
          modelo: "claude-haiku-5-5",
          esforco: "low",
          motivo: "padrao",
          motivoSubida: null,
          uso: { entrada: 1, saida: 1, cacheLeitura: 0, cacheEscrita5m: 0, cacheEscrita1h: 0 },
          custoNanoUsd: 1_001n,
          cambioCentavosPorDolar: 550,
          stopReason: "end_turn",
          erro: null,
          duracaoMs: 1,
        }),
      ),
    );
    const custo = await s.conversas.custoDaConversa(m.empresa, c.id);
    expect(custo?.chamadas).toHaveLength(12);
    expect(custo?.custoNanoUsd).toBe(12_012n);
    expect(custo?.custoMicrocentavos).toBe(12n * 551n);
  });
});

describe("S6b. chamar o dono e confirmar ao mesmo tempo (R8): sem impasse e sem agenda gravada depois do chamado", () => {
  it("em 6 conversas, cada confirmação ou grava antes do chamado ou recusa com vez_perdida; a conversa termina sempre chamada", async () => {
    const dia = diaDeHoje(3);
    const itens: Array<{ conversa: Conversa; propostaId: string; hora: string }> = [];
    for (let i = 1; i <= 6; i++) {
      const conversa = await conversaDe(i);
      const hora = ["09:00", "10:00", "11:00", "14:00", "15:00", "16:00"][i - 1] ?? "09:00";
      const { propostaId } = await proporOk(s, m, conversa, dia, hora, { nome: `Pessoa ${i}` });
      itens.push({ conversa, propostaId, hora });
    }
    const [confirmacoes] = await Promise.all([
      Promise.all(
        itens.map((i) =>
          confirmar(s, i.conversa, i.propostaId).then(
            (r) => (r.ok ? "gravou" : `recusou:${r.motivo}`),
            (e: unknown) => (e as { codigo?: string }).codigo ?? "erro",
          ),
        ),
      ),
      Promise.all(
        itens.map(async (i) =>
          s.conversas.chamarDono(await vezDe(s, i.conversa), { motivo: "outro" }),
        ),
      ),
    ]);
    // Nenhum impasse nem erro inesperado: cada confirmação gravou ou perdeu a vez.
    for (const r of confirmacoes) {
      expect(["gravou", "vez_perdida"]).toContain(r);
    }
    const gravadas = confirmacoes.filter((r) => r === "gravou").length;
    expect(await contar(a, m.empresa, "agendamentos")).toBe(gravadas);
    expect(await contar(a, m.empresa, "conversas", "estado = 'precisa_do_dono'")).toBe(6);
    // Quem perdeu a vez não deixou agendamento, cliente nem proposta confirmada.
    expect(await contar(a, m.empresa, "clientes")).toBe(gravadas);
    expect(await contar(a, m.empresa, "propostas_agendamento", "estado = 'confirmada'")).toBe(
      gravadas,
    );
  });
});
