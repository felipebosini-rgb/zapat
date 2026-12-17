import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cancelar, marcar } from "../src/db/agenda.ts";
import { clientePorTelefone } from "../src/db/clientes.ts";
import { gradeDoDia } from "../src/db/link-publico.ts";
import { ErroSecretariaAgenda } from "../src/db/secretaria-agenda.ts";
import { ATOR_LINK_PUBLICO, ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import type { ContextoConversa } from "../src/dominio/secretaria.ts";
import { normalizarTelefone } from "../src/dominio/telefone.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  decifradoDeTeste,
  diaDeHoje,
  erroDe,
  fecharAmbiente,
  inserirAgendamento,
  inserirBloqueio,
  limparTudo,
  paresSobrepostos,
  semearProfissional,
  sp,
} from "./ajudantes/agenda.ts";
import {
  agendamentosDe,
  auditoriaDe,
  clientesDe,
  gestoesDe,
  linkDe,
  type MundoLink,
  semearAgendamentoDoLink,
  tokenNovo,
} from "./ajudantes/link-marcacao.ts";
import {
  abrirConversa,
  contar,
  ctxDe,
  deslocarJanela,
  envelhecerVez,
  lerComoDono,
  marcarPelaSecretaria,
  mundoSecretaria,
  propor,
  proporEConfirmar,
  proporOk,
  propostasDe,
  type Secretaria,
  secretariaDe,
  semearAgendamentoDaSecretaria,
  telefoneReal,
  vezDe,
} from "./ajudantes/secretaria.ts";

let a: Ambiente;
let s: Secretaria;

beforeAll(async () => {
  a = await abrirAmbiente(8);
  s = secretariaDe(a);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

/** Conversa de WhatsApp (telefone real) do cliente `n`: é com ele que o link e o painel também marcam. */
const conversaDe = (m: MundoLink, n: number) =>
  abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(n) });

const chamarDonoDe = async (m: MundoLink, conversaId: string): Promise<void> => {
  await s.conversas.chamarDono(await vezDe(s, { id: conversaId, empresaId: m.empresa }), {
    motivo: "outro",
  });
};

const alterarEmpresa = (m: MundoLink, sql: string, valores: unknown[] = []) =>
  comoDonoAtor(a.dono, m.empresa, a.ator, (c) => c.query(sql, valores));

// ---------------------------------------------------------------------------------------------
// S5. R3: a secretária enxerga a mesma grade do link
// ---------------------------------------------------------------------------------------------

describe("S5. horários (R3): a secretária vê exatamente o que o link público vê", () => {
  it("os horários livres são os `livre` de gradeDoDia, em ordem, com o rótulo local", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const dia = diaDeHoje(4);
    // Um agendamento e um compromisso pessoal tiram horários da grade.
    await inserirAgendamento(a, {
      empresa: m.empresa,
      profissional: m.profissional,
      servico: m.servico,
      inicio: sp(dia, "10:00"),
      fim: sp(dia, "10:30"),
    });
    await inserirBloqueio(a, {
      empresa: m.empresa,
      profissional: m.profissional,
      inicio: sp(dia, "14:00"),
      fim: sp(dia, "15:00"),
    });
    const grade = await gradeDoDia(m.empresa, {
      servicoId: m.servico,
      profissionalId: m.profissional,
      dia,
    });
    const esperados = grade.filter((h) => h.livre);
    expect(esperados.length).toBeGreaterThan(10);
    const doLink = (await s.agenda.horariosDaSecretaria(ctxDe(conv), m.servico, dia)).map((h) => [
      h.inicio.getTime(),
      h.rotulo,
    ]);
    expect(doLink).toEqual(esperados.slice(0, 40).map((h) => [h.inicio.getTime(), h.rotulo]));
    const rotulos = doLink.map((x) => x[1]);
    expect(rotulos).not.toContain("10:00");
    expect(rotulos).not.toContain("10:15");
    expect(rotulos).not.toContain("14:00");
    expect(rotulos).not.toContain("14:30");
    expect(rotulos).toContain("09:00");
    expect(rotulos).toContain("10:30");
    expect(rotulos).not.toContain("12:00");
  });

  it("devolve no máximo 40 horários, sem repetir, ordenados (dois profissionais, grade de 15 minutos)", async () => {
    const m = await mundoSecretaria(a);
    await semearProfissional(a, m.empresa, { nome: "Ana", servicos: [m.servico] });
    const conv = await conversaDe(m, 1);
    const lista = await s.agenda.horariosDaSecretaria(ctxDe(conv), m.servico, diaDeHoje(5));
    expect(lista).toHaveLength(40);
    const instantes = lista.map((h) => h.inicio.getTime());
    expect([...instantes].sort((x, y) => x - y)).toEqual(instantes);
    expect(new Set(lista.map((h) => `${h.profissionalId}:${h.inicio.getTime()}`)).size).toBe(40);
    expect(new Set(lista.map((h) => h.profissionalNome))).toEqual(new Set(["Ana", "Ju"]));
    const so = await s.agenda.horariosDaSecretaria(
      ctxDe(conv),
      m.servico,
      diaDeHoje(5),
      m.profissional,
    );
    expect(so.every((h) => h.profissionalId === m.profissional)).toBe(true);
    expect(so.length).toBeGreaterThan(10);
  });

  it("dia 59 vale e dia 60 não (60 dias do link); passado, fora da grade e segundos são recusados", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const ctx = ctxDe(conv);
    expect(
      (await s.agenda.horariosDaSecretaria(ctx, m.servico, diaDeHoje(59))).length,
    ).toBeGreaterThan(0);
    expect(await s.agenda.horariosDaSecretaria(ctx, m.servico, diaDeHoje(60))).toEqual([]);
    expect(await s.agenda.horariosDaSecretaria(ctx, m.servico, diaDeHoje(-1))).toEqual([]);
    expect(await s.agenda.horariosDaSecretaria(ctx, m.servico, "2027-02-30")).toEqual([]);
    expect(await s.agenda.horariosDaSecretaria(ctx, "nao-e-uuid", diaDeHoje(3))).toEqual([]);
    expect(await s.agenda.horariosDaSecretaria(ctx, m.servico, diaDeHoje(3), "ruim")).toEqual([]);
    expect(await propor(s, m, conv, diaDeHoje(59), "10:00")).toMatchObject({ ok: true });
    for (const dia of [diaDeHoje(60), diaDeHoje(61)]) {
      expect(await propor(s, m, conv, dia, "10:00"), dia).toEqual({
        ok: false,
        motivo: "indisponivel",
      });
    }
    expect(await propor(s, m, conv, diaDeHoje(90), "10:00")).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(await propor(s, m, conv, diaDeHoje(-1), "10:00")).toMatchObject({ ok: false });
    expect(await propor(s, m, conv, diaDeHoje(3), "10:07")).toEqual({
      ok: false,
      motivo: "indisponivel",
    });
    const comSegundos = await s.agenda.proporMarcacao(
      ctx,
      await vezDe(s, conv),
      {
        servicoId: m.servico,
        profissionalId: m.profissional,
        inicio: new Date(sp(diaDeHoje(3), "10:00").getTime() + 5_000),
        nomeCliente: "Maria",
      },
      1,
    );
    expect(comSegundos).toEqual({ ok: false, motivo: "dado_invalido" });
  });

  it("antecedência mínima: dentro dela não há horário nem proposta; passada, volta", async () => {
    const m = await mundoSecretaria(a, { antecedenciaMin: 2880 });
    const conv = await conversaDe(m, 1);
    expect(await s.agenda.horariosDaSecretaria(ctxDe(conv), m.servico, diaDeHoje(1))).toEqual([]);
    expect(await propor(s, m, conv, diaDeHoje(1), "10:00")).toEqual({
      ok: false,
      motivo: "indisponivel",
    });
    expect(await propor(s, m, conv, diaDeHoje(4), "10:00")).toMatchObject({ ok: true });
  });

  it("serviços da secretária: ativos, com profissionais ativos; preço some quando o dono desliga 'informar preços'", async () => {
    const m = await mundoSecretaria(a);
    const inativo = semearProfissional(a, m.empresa, {
      nome: "Zeca",
      ativo: false,
      servicos: [m.servico],
    });
    await inativo;
    const conv = await conversaDe(m, 1);
    const com = await s.agenda.servicosDaSecretaria(ctxDe(conv));
    expect(com).toEqual([
      {
        id: m.servico,
        nome: "Corte",
        duracaoMin: 30,
        precoCentavos: 5000,
        profissionais: [{ id: m.profissional, nome: "Ju" }],
      },
    ]);
    await s.config.salvarConfigSecretaria(m.empresa, a.ator, {
      nomeAtendente: "Duda",
      tom: "formal",
      informarPrecos: false,
      informacoesNegocio: null,
    });
    const sem = await s.agenda.servicosDaSecretaria(ctxDe(conv));
    expect(sem[0]?.precoCentavos).toBeNull();
    // O resumo da proposta também omite o preço.
    const { resumo } = await proporOk(s, m, conv, diaDeHoje(3), "10:00");
    expect(resumo).not.toContain("R$");
    await alterarEmpresa(m, "UPDATE public.servicos SET ativo = false WHERE id = $1", [m.servico]);
    expect(await s.agenda.servicosDaSecretaria(ctxDe(conv))).toEqual([]);
    expect(await s.agenda.horariosDaSecretaria(ctxDe(conv), m.servico, diaDeHoje(3))).toEqual([]);
    expect(await propor(s, m, conv, diaDeHoje(4), "10:00")).toEqual({
      ok: false,
      motivo: "indisponivel",
    });
  });
});

// ---------------------------------------------------------------------------------------------
// S9. R2 e R8: só o que é do cliente da conversa; só em conversa ativa
// ---------------------------------------------------------------------------------------------

describe("S9. R2: o agendamento é do telefone da conversa; qualquer outro caso é 'não encontrado'", () => {
  it("outro telefone, outra empresa e id inexistente dão a MESMA resposta, para remarcar e para cancelar", async () => {
    const A = await mundoSecretaria(a, { nome: "A" });
    const B = await mundoSecretaria(a, { nome: "B" });
    const dona = await conversaDe(A, 1);
    const alvo = await marcarPelaSecretaria(s, A, dona, diaDeHoje(5), "10:00");
    const alvoB = await marcarPelaSecretaria(s, B, await conversaDe(B, 1), diaDeHoje(5), "10:00");
    const outra = await conversaDe(A, 2);
    const naoExiste = "0198d3a0-0000-7000-8000-00000000abcd";
    const destino = { inicio: sp(diaDeHoje(6), "11:00") };
    for (const id of [alvo, alvoB, naoExiste]) {
      expect(
        await s.agenda.proporCancelamento(ctxDe(outra), await vezDe(s, outra), id, 1),
        id,
      ).toEqual({
        ok: false,
        motivo: "nao_encontrado",
      });
      expect(
        await s.agenda.proporRemarcacao(ctxDe(outra), await vezDe(s, outra), id, destino, 1),
        id,
      ).toEqual({
        ok: false,
        motivo: "nao_encontrado",
      });
    }
    // O próprio dono (telefone 1) acha o dele e não acha o da outra empresa.
    expect(await s.agenda.proporCancelamento(ctxDe(dona), await vezDe(s, dona), alvoB, 1)).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
    expect(
      await s.agenda.proporCancelamento(ctxDe(dona), await vezDe(s, dona), alvo, 1),
    ).toMatchObject({ ok: true });
    // Nada mudou no banco por causa dos palpites.
    expect((await agendamentosDe(a, A.empresa)).map((l) => l.status)).toEqual(["confirmado"]);
    expect((await agendamentosDe(a, B.empresa)).map((l) => l.status)).toEqual(["confirmado"]);
  });

  it("cliente que ainda não tem cadastro não acha nada; lista de agendamentos só mostra os do telefone, sem nome nem telefone", async () => {
    const m = await mundoSecretaria(a);
    const dona = await conversaDe(m, 1);
    const outra = await conversaDe(m, 2);
    expect(await s.agenda.agendamentosDoCliente(ctxDe(dona))).toEqual([]);
    const um = await marcarPelaSecretaria(s, m, dona, diaDeHoje(5), "10:00");
    const dois = await marcarPelaSecretaria(s, m, dona, diaDeHoje(4), "10:00");
    await marcarPelaSecretaria(s, m, outra, diaDeHoje(4), "11:00", { nome: "Outra Pessoa" });
    const lista = await s.agenda.agendamentosDoCliente(ctxDe(dona));
    expect(lista.map((x) => x.id)).toEqual([dois, um]);
    expect(Object.keys(lista[0] ?? {}).sort()).toEqual(
      ["dia", "id", "inicio", "podeAlterar", "profissionalNome", "rotulo", "servicoNome"].sort(),
    );
    expect(lista[0]).toMatchObject({
      dia: diaDeHoje(4),
      rotulo: "10:00",
      servicoNome: "Corte",
      podeAlterar: true,
    });
    expect(JSON.stringify(lista)).not.toMatch(/Maria|Outra Pessoa|9\d{8}/);
    // Cancelado e passado não aparecem.
    expect(
      await s.agenda.proporCancelamento(ctxDe(dona), await vezDe(s, dona), dois, 2),
    ).toMatchObject({ ok: true });
    expect(await cancelar(m.empresa, a.ator, dois)).toBe("ok");
    expect((await s.agenda.agendamentosDoCliente(ctxDe(dona))).map((x) => x.id)).toEqual([um]);
  });

  it("contexto forjado: o `clienteId` do contexto é ignorado; telefone e conversa de outro dono não valem", async () => {
    const A = await mundoSecretaria(a, { nome: "A" });
    const B = await mundoSecretaria(a, { nome: "B" });
    const dona = await conversaDe(A, 1);
    const intrusa = await conversaDe(A, 2);
    const alvo = await marcarPelaSecretaria(s, A, dona, diaDeHoje(5), "10:00");
    const clienteDaDona = (await agendamentosDe(a, A.empresa))[0]?.cliente_id ?? null;
    expect(clienteDaDona).not.toBeNull();
    const nao = { ok: false, motivo: "nao_encontrado" } as const;
    const vezIntrusa = await vezDe(s, intrusa);
    // clienteId forjado na conversa da intrusa
    const forjado: ContextoConversa = { ...ctxDe(intrusa), clienteId: clienteDaDona };
    expect(await s.agenda.proporCancelamento(forjado, vezIntrusa, alvo, 1)).toEqual(nao);
    expect(await s.agenda.agendamentosDoCliente(forjado)).toEqual([]);
    // índice da dona na conversa da intrusa: a conversa não confere
    const misturado: ContextoConversa = { ...ctxDe(intrusa), telefoneIndice: dona.telefoneIndice };
    expect(await s.agenda.proporCancelamento(misturado, vezIntrusa, alvo, 1)).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(await s.agenda.agendamentosDoCliente(misturado)).toEqual([]);
    expect(await propor(s, A, intrusa, diaDeHoje(6), "10:00")).toMatchObject({ ok: true });
    const misturadoPropor = await s.agenda.proporMarcacao(
      misturado,
      vezIntrusa,
      {
        servicoId: A.servico,
        profissionalId: A.profissional,
        inicio: sp(diaDeHoje(6), "11:00"),
        nomeCliente: "X",
      },
      1,
    );
    expect(misturadoPropor).toEqual({ ok: false, motivo: "dado_invalido" });
    // empresa de outra: a conversa não existe lá
    const deOutraEmpresa: ContextoConversa = { ...ctxDe(dona), empresaId: B.empresa };
    // (a vez da dona é da empresa A: com o contexto de B não combina, e nada é gravado)
    await expect(
      s.agenda.proporCancelamento(deOutraEmpresa, await vezDe(s, dona), alvo, 1),
    ).rejects.toMatchObject({ codigo: "vez_perdida" });
    // vez e contexto forjados juntos para a empresa B: a conversa não existe lá, sem vez
    const vezDeOutraEmpresa = { ...(await vezDe(s, dona)), empresaId: B.empresa };
    await expect(
      s.agenda.proporCancelamento(deOutraEmpresa, vezDeOutraEmpresa, alvo, 1),
    ).rejects.toMatchObject({ codigo: "vez_perdida" });
    expect(await s.agenda.agendamentosDoCliente(deOutraEmpresa)).toEqual([]);
    // índice com tamanho errado e conversa que não é uuid
    expect(
      await s.agenda.agendamentosDoCliente({ ...ctxDe(dona), telefoneIndice: Buffer.alloc(5) }),
    ).toEqual([]);
    expect(await s.agenda.agendamentosDoCliente({ ...ctxDe(dona), conversaId: "ruim" })).toEqual(
      [],
    );
    expect(await s.agenda.proporCancelamento(ctxDe(dona), await vezDe(s, dona), "ruim", 1)).toEqual(
      {
        ok: false,
        motivo: "dado_invalido",
      },
    );
    expect(
      await s.agenda.confirmarProposta(
        { ...ctxDe(dona), telefoneIndice: Buffer.alloc(5) },
        await vezDe(s, dona),
        alvo,
      ),
    ).toEqual({
      ok: false,
      motivo: "nao_encontrada",
    });
  });

  it("proposta de outra conversa ou de outra empresa não se confirma; de outro cliente também não", async () => {
    const A = await mundoSecretaria(a, { nome: "A" });
    const B = await mundoSecretaria(a, { nome: "B" });
    const c1 = await conversaDe(A, 1);
    const c2 = await conversaDe(A, 2);
    const cb = await conversaDe(B, 1);
    const { propostaId } = await proporOk(s, A, c1, diaDeHoje(5), "10:00");
    const nao = { ok: false, motivo: "nao_encontrada" } as const;
    expect(await s.agenda.confirmarProposta(ctxDe(c2), await vezDe(s, c2), propostaId)).toEqual(
      nao,
    );
    expect(await s.agenda.confirmarProposta(ctxDe(cb), await vezDe(s, cb), propostaId)).toEqual(
      nao,
    );
    expect(
      await s.agenda.confirmarProposta(
        { ...ctxDe(c2), conversaId: c1.id },
        await vezDe(s, c1),
        propostaId,
      ),
    ).toEqual(nao);
    expect(await contar(a, A.empresa, "agendamentos")).toBe(0);
    expect((await propostasDe(a, A.empresa))[0]?.estado).toBe("aberta");
  });
});

describe("S9. R8: conversa que chamou o dono ou com a janela vencida não mexe na agenda", () => {
  it("depois de chamar o dono: nenhuma proposta nova, a aberta não confirma, e liberar devolve a mão", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const feito = await marcarPelaSecretaria(s, m, conv, diaDeHoje(5), "10:00");
    const aberta = await proporOk(s, m, conv, diaDeHoje(6), "10:00");
    await chamarDonoDe(m, conv.id);
    // R8: a conversa saiu de `ativa`, então a vez do turno não vale mais para a agenda (a corrida
    // com `chamarDono` está fechada pela trava da conversa): nada é proposto nem confirmado.
    const vez = await vezDe(s, conv);
    const perdida = { codigo: "vez_perdida" };
    await expect(propor(s, m, conv, diaDeHoje(6), "11:00")).rejects.toMatchObject(perdida);
    await expect(s.agenda.proporCancelamento(ctxDe(conv), vez, feito, 3)).rejects.toMatchObject(
      perdida,
    );
    await expect(
      s.agenda.proporRemarcacao(ctxDe(conv), vez, feito, { inicio: sp(diaDeHoje(7), "10:00") }, 3),
    ).rejects.toMatchObject(perdida);
    await expect(
      s.agenda.confirmarProposta(ctxDe(conv), vez, aberta.propostaId),
    ).rejects.toMatchObject(perdida);
    expect(await s.agenda.servicosDaSecretaria(ctxDe(conv))).toEqual([]);
    expect(await s.agenda.horariosDaSecretaria(ctxDe(conv), m.servico, diaDeHoje(3))).toEqual([]);
    expect((await propostasDe(a, m.empresa)).map((p) => p.estado)).toEqual([
      "confirmada",
      "aberta",
    ]);
    expect(await contar(a, m.empresa, "agendamentos")).toBe(1);
    expect(await s.conversas.liberarConversa(m.empresa, conv.id, a.ator)).toBe(true);
    expect(
      await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), aberta.propostaId),
    ).toMatchObject({
      ok: true,
    });
    expect(await contar(a, m.empresa, "agendamentos")).toBe(2);
  });

  it("janela de 24 horas vencida: propor e confirmar são recusados", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const { propostaId } = await proporOk(s, m, conv, diaDeHoje(5), "10:00");
    await deslocarJanela(a, m.empresa, conv.id, 25);
    expect(await propor(s, m, conv, diaDeHoje(5), "11:00")).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), propostaId)).toEqual(
      {
        ok: false,
        motivo: "nao_encontrada",
      },
    );
    expect(await contar(a, m.empresa, "agendamentos")).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// Marcar, confirmar, idempotência
// ---------------------------------------------------------------------------------------------

describe("confirmar a marcação: cliente, preço, origem e idempotência", () => {
  it("cria o cliente (cifrado), o agendamento 'secretaria' com o preço do serviço e liga a conversa ao cliente", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const antes = await s.conversas.lerConversa(m.empresa, conv.id);
    expect(antes?.clienteId).toBeNull();
    const r = await proporEConfirmar(s, m, conv, diaDeHoje(4), "15:00", {
      nome: "  Maria da Silva ",
    });
    expect(r).toMatchObject({ ok: true, repetido: false, tipo: "marcar" });
    const ags = await agendamentosDe(a, m.empresa);
    expect(ags).toHaveLength(1);
    const ag = ags[0];
    expect(ag).toMatchObject({
      status: "confirmado",
      origem: "secretaria",
      preco_centavos: 5000,
      remarcado_de_id: null,
      servico_id: m.servico,
      profissional_id: m.profissional,
    });
    expect(ag?.inicio.getTime()).toBe(sp(diaDeHoje(4), "15:00").getTime());
    expect(ag?.fim.getTime()).toBe(sp(diaDeHoje(4), "15:30").getTime());
    expect(
      decifradoDeTeste(m.empresa, "agendamentos.cliente_nome", ag?.cliente_nome ?? Buffer.alloc(0)),
    ).toBe("Maria da Silva");
    const clientes = await clientesDe(a, m.empresa);
    expect(clientes).toHaveLength(1);
    expect(ag?.cliente_id).toBe(clientes[0]?.id);
    const lido = await clientePorTelefone(m.empresa, telefoneReal(1));
    expect(lido?.nome).toBe("Maria da Silva");
    expect(normalizarTelefone(lido?.telefone ?? "")).toBe(normalizarTelefone(telefoneReal(1)));
    expect(clientes[0]?.telefone_indice.equals(conv.telefoneIndice)).toBe(true);
    const depois = await s.conversas.lerConversa(m.empresa, conv.id);
    expect(depois).toMatchObject({
      clienteId: ag?.cliente_id,
      desfecho: "resolvido",
      trocasSemResolver: 0,
    });
    const [p] = await propostasDe(a, m.empresa);
    expect(p).toMatchObject({ estado: "confirmada", agendamento_id: ag?.id });
    expect(r.ok && r.resumo).toMatch(/^Corte com Ju, .+ 15:00, R\$ 50,00$/);
    // Sem token de gestão (a secretária não cria link de gestão) e a auditoria tem o ator dela.
    expect(await gestoesDe(a, m.empresa)).toEqual([]);
    const aud = await auditoriaDe(a, m.empresa, "agendamentos");
    expect(aud.map((x) => x.ator_id)).toContain(ATOR_SECRETARIA);
    expect(await paresSobrepostos(a, m.empresa)).toBe(0);
  });

  it("reaproveita o cliente que o link já cadastrou (mesmo telefone), sem duplicar nem trocar o nome", async () => {
    const m = await mundoSecretaria(a);
    const pelo = await linkDe(a).marcarPeloLink(
      m.empresa,
      {
        servicoId: m.servico,
        profissionalId: m.profissional,
        inicio: sp(diaDeHoje(3), "10:00"),
        nome: "Ana Original",
        telefone: telefoneReal(1),
      },
      tokenNovo(),
    );
    expect(pelo.ok).toBe(true);
    const conv = await conversaDe(m, 1);
    await marcarPelaSecretaria(s, m, conv, diaDeHoje(4), "10:00", { nome: "Outro Nome" });
    const clientes = await clientesDe(a, m.empresa);
    expect(clientes).toHaveLength(1);
    expect((await clientePorTelefone(m.empresa, telefoneReal(1)))?.nome).toBe("Ana Original");
    expect((await agendamentosDe(a, m.empresa)).map((l) => l.origem)).toEqual([
      "link",
      "secretaria",
    ]);
    expect(new Set((await agendamentosDe(a, m.empresa)).map((l) => l.cliente_id)).size).toBe(1);
  });

  it("confirmar de novo devolve o mesmo resultado (repetido) e não grava nada; resumo igual", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const { propostaId } = await proporOk(s, m, conv, diaDeHoje(4), "10:00");
    const r1 = await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), propostaId);
    const r2 = await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), propostaId);
    const r3 = await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), propostaId);
    expect(r1).toMatchObject({ ok: true, repetido: false });
    expect(r2).toEqual({ ...r1, repetido: true });
    expect(r3).toEqual(r2);
    expect(await contar(a, m.empresa, "agendamentos")).toBe(1);
    expect(await contar(a, m.empresa, "clientes")).toBe(1);
  });

  it("uma proposta recusada na confirmação vira 'indisponivel' e não deixa cadastro de cliente para trás", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const { propostaId } = await proporOk(s, m, conv, diaDeHoje(4), "10:00");
    await inserirAgendamento(a, {
      empresa: m.empresa,
      profissional: m.profissional,
      servico: m.servico,
      inicio: sp(diaDeHoje(4), "10:00"),
      fim: sp(diaDeHoje(4), "10:30"),
    });
    expect(await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), propostaId)).toEqual(
      {
        ok: false,
        motivo: "indisponivel",
      },
    );
    expect(await contar(a, m.empresa, "clientes")).toBe(0);
    expect((await propostasDe(a, m.empresa))[0]?.estado).toBe("indisponivel");
    expect(await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), propostaId)).toEqual(
      {
        ok: false,
        motivo: "vencida",
      },
    );
    expect((await s.conversas.lerConversa(m.empresa, conv.id))?.clienteId).toBeNull();
  });

  it("entradas ruins na proposta: nome vazio ou enorme, serviço e profissional que não casam, seq inválido", async () => {
    const m = await mundoSecretaria(a);
    const outro = await semearProfissional(a, m.empresa, { nome: "Sem Corte" });
    const conv = await conversaDe(m, 1);
    for (const nome of ["", "   ", "x".repeat(201)]) {
      expect(
        await propor(s, m, conv, diaDeHoje(3), "10:00", { nome }),
        JSON.stringify(nome.length),
      ).toEqual({
        ok: false,
        motivo: "dado_invalido",
      });
    }
    expect(await propor(s, m, conv, diaDeHoje(3), "10:00", { profissional: outro })).toEqual({
      ok: false,
      motivo: "indisponivel",
    });
    expect(await propor(s, m, conv, diaDeHoje(3), "10:00", { servico: outro })).toEqual({
      ok: false,
      motivo: "indisponivel",
    });
    expect(await propor(s, m, conv, diaDeHoje(3), "10:00", { servico: "ruim" })).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(await propor(s, m, conv, diaDeHoje(3), "10:00", { seq: -1 })).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(await contar(a, m.empresa, "propostas_agendamento")).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// S8. R10: cancelar e remarcar
// ---------------------------------------------------------------------------------------------

describe("S8. R10: cancelar só muda o estado; remarcar copia os bytes e o preço originais", () => {
  it("cancelar: o agendamento fica, status 'cancelado', sem justificativa; a proposta confirma sem agendamento novo", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const id = await marcarPelaSecretaria(s, m, conv, diaDeHoje(4), "10:00");
    const [antes] = await agendamentosDe(a, m.empresa);
    const p = await s.agenda.proporCancelamento(ctxDe(conv), await vezDe(s, conv), id, 2);
    expect(p.ok && p.resumo).toMatch(/^Cancelar Corte com Ju, .+ 10:00$/);
    if (!p.ok) {
      throw new Error("sem proposta");
    }
    const r = await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), p.propostaId);
    expect(r).toMatchObject({ ok: true, repetido: false, tipo: "cancelar", agendamentoId: id });
    const todos = await agendamentosDe(a, m.empresa);
    expect(todos).toHaveLength(1);
    const [depois] = todos;
    expect(depois).toMatchObject({
      status: "cancelado",
      motivo_cancelamento: null,
      origem: "secretaria",
    });
    expect(depois?.cliente_nome.equals(antes?.cliente_nome ?? Buffer.alloc(0))).toBe(true);
    expect(depois?.preco_centavos).toBe(antes?.preco_centavos);
    expect(depois?.inicio).toEqual(antes?.inicio);
    const props = await propostasDe(a, m.empresa);
    expect(props.at(-1)).toMatchObject({
      tipo: "cancelar",
      estado: "confirmada",
      agendamento_id: null,
      agendamento_alvo_id: id,
    });
    // Idempotente, e o horário voltou a ficar livre.
    expect(
      await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), p.propostaId),
    ).toMatchObject({
      ok: true,
      repetido: true,
    });
    expect(
      (await s.agenda.horariosDaSecretaria(ctxDe(conv), m.servico, diaDeHoje(4))).map(
        (h) => h.rotulo,
      ),
    ).toContain("10:00");
    // O agendamento cancelado não aparece mais nem pode ser cancelado de novo.
    expect(await s.agenda.proporCancelamento(ctxDe(conv), await vezDe(s, conv), id, 3)).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
  });

  it("remarcar: o novo copia cliente, bytes do nome, origem e preço; o antigo vira 'remarcado'; o preço não acompanha o serviço", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const id = await marcarPelaSecretaria(s, m, conv, diaDeHoje(4), "10:00");
    const [original] = await agendamentosDe(a, m.empresa);
    // O dono sobe o preço do serviço depois: a remarcação mantém o combinado.
    await alterarEmpresa(m, "UPDATE public.servicos SET preco_centavos = 9000 WHERE id = $1", [
      m.servico,
    ]);
    const p = await s.agenda.proporRemarcacao(
      ctxDe(conv),
      await vezDe(s, conv),
      id,
      { inicio: sp(diaDeHoje(6), "16:00") },
      2,
    );
    expect(p.ok && p.resumo).toMatch(
      /^Remarcar Corte com Ju: de .+ 10:00 para .+ 16:00, R\$ 50,00$/,
    );
    if (!p.ok) {
      throw new Error("sem proposta");
    }
    const r = await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), p.propostaId);
    expect(r).toMatchObject({ ok: true, repetido: false, tipo: "remarcar" });
    const todos = await agendamentosDe(a, m.empresa);
    expect(todos.map((l) => l.status)).toEqual(["remarcado", "confirmado"]);
    const [velho, novo] = todos;
    expect(r.ok && r.agendamentoId).toBe(novo?.id);
    expect(novo).toMatchObject({
      origem: "secretaria",
      preco_centavos: 5000,
      remarcado_de_id: id,
      cliente_id: original?.cliente_id,
      servico_id: m.servico,
    });
    expect(novo?.cliente_nome.equals(original?.cliente_nome ?? Buffer.alloc(0))).toBe(true);
    expect(novo?.inicio.getTime()).toBe(sp(diaDeHoje(6), "16:00").getTime());
    expect(novo?.fim.getTime()).toBe(sp(diaDeHoje(6), "16:30").getTime());
    expect(velho?.id).toBe(id);
    expect(
      await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), p.propostaId),
    ).toMatchObject({
      ok: true,
      repetido: true,
    });
    expect(await contar(a, m.empresa, "agendamentos")).toBe(2);
    expect(await paresSobrepostos(a, m.empresa)).toBe(0);
  });

  it("remarcar um agendamento que veio do link (mesmo cliente) mantém a origem 'link' e os bytes", async () => {
    const m = await mundoSecretaria(a);
    const semeado = await semearAgendamentoDoLink(a, m, {
      inicio: sp(diaDeHoje(4), "10:00"),
      fim: sp(diaDeHoje(4), "10:30"),
      telefone: telefoneReal(1),
      nome: "Cliente do Link",
    });
    const conv = await conversaDe(m, 1);
    expect((await s.agenda.agendamentosDoCliente(ctxDe(conv))).map((x) => x.id)).toEqual([
      semeado.id,
    ]);
    const p = await s.agenda.proporRemarcacao(
      ctxDe(conv),
      await vezDe(s, conv),
      semeado.id,
      { inicio: sp(diaDeHoje(5), "11:00") },
      1,
    );
    expect(p.ok).toBe(true);
    if (!p.ok) {
      return;
    }
    expect(
      await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), p.propostaId),
    ).toMatchObject({ ok: true });
    const todos = await agendamentosDe(a, m.empresa);
    expect(todos.map((l) => [l.status, l.origem])).toEqual([
      ["remarcado", "link"],
      ["confirmado", "link"],
    ]);
    expect(todos[1]?.cliente_nome.equals(todos[0]?.cliente_nome ?? Buffer.alloc(0))).toBe(true);
    // Como no painel, a linha nova não ganha código de gestão: só a antiga (agora 'remarcado') tem.
    expect((await gestoesDe(a, m.empresa)).map((g) => g.agendamento_id)).toEqual([semeado.id]);
    // Trocar de profissional, desde que faça o serviço: vale; um que não faz, não.
    const ana = await semearProfissional(a, m.empresa, { nome: "Ana", servicos: [m.servico] });
    const semServico = await semearProfissional(a, m.empresa, { nome: "Bia" });
    const novoId = todos[1]?.id ?? "";
    expect(
      await s.agenda.proporRemarcacao(
        ctxDe(conv),
        await vezDe(s, conv),
        novoId,
        { profissionalId: semServico, inicio: sp(diaDeHoje(5), "12:30") },
        2,
      ),
    ).toEqual({ ok: false, motivo: "indisponivel" });
    const troca = await s.agenda.proporRemarcacao(
      ctxDe(conv),
      await vezDe(s, conv),
      novoId,
      { profissionalId: ana, inicio: sp(diaDeHoje(5), "14:00") },
      2,
    );
    expect(troca.ok && troca.resumo).toMatch(
      /^Remarcar Corte: de .+ 11:00 com Ju para .+ 14:00 com Ana, R\$ 50,00$/,
    );
  });

  it("remarcar para horário ocupado, fora da grade ou fora do prazo é recusado; o agendamento fica como estava", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const id = await marcarPelaSecretaria(s, m, conv, diaDeHoje(9), "10:00");
    await inserirBloqueio(a, {
      empresa: m.empresa,
      profissional: m.profissional,
      inicio: sp(diaDeHoje(10), "10:00"),
      fim: sp(diaDeHoje(10), "11:00"),
    });
    for (const quando of [
      sp(diaDeHoje(10), "10:00"),
      sp(diaDeHoje(10), "10:07"),
      sp(diaDeHoje(-1), "10:00"),
    ]) {
      expect(
        await s.agenda.proporRemarcacao(
          ctxDe(conv),
          await vezDe(s, conv),
          id,
          { inicio: quando },
          2,
        ),
      ).toMatchObject({
        ok: false,
      });
    }
    expect(
      await s.agenda.proporRemarcacao(
        ctxDe(conv),
        await vezDe(s, conv),
        id,
        { inicio: sp(diaDeHoje(10), "10:00") },
        2,
      ),
    ).toEqual({ ok: false, motivo: "indisponivel" });
    // O dono aumenta a antecedência para 7 dias: o que começa antes disso passa do prazo.
    await alterarEmpresa(m, "UPDATE public.empresas SET antecedencia_min = 10080 WHERE id = $1", [
      m.empresa,
    ]);
    const semeado = await semearAgendamentoDaSecretaria(a, m, {
      inicio: sp(diaDeHoje(3), "10:00"),
      fim: sp(diaDeHoje(3), "10:30"),
      telefone: telefoneReal(1),
    });
    expect(
      await s.agenda.proporCancelamento(ctxDe(conv), await vezDe(s, conv), semeado, 2),
    ).toEqual({
      ok: false,
      motivo: "fora_do_prazo",
    });
    expect(
      await s.agenda.proporRemarcacao(
        ctxDe(conv),
        await vezDe(s, conv),
        semeado,
        { inicio: sp(diaDeHoje(12), "10:00") },
        2,
      ),
    ).toEqual({ ok: false, motivo: "fora_do_prazo" });
    const lista = await s.agenda.agendamentosDoCliente(ctxDe(conv));
    expect(lista.find((x) => x.id === semeado)?.podeAlterar).toBe(false);
    expect(lista.find((x) => x.id === id)?.podeAlterar).toBe(true);
    expect((await agendamentosDe(a, m.empresa)).map((l) => l.status)).toEqual([
      "confirmado",
      "confirmado",
    ]);
  });

  it("entre propor e confirmar o mundo muda: 'ja_alterado', 'fora_do_prazo' e 'indisponivel', sem efeito parcial", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const id = await marcarPelaSecretaria(s, m, conv, diaDeHoje(4), "10:00");
    // 1. O painel cancela o agendamento depois da proposta de remarcar.
    const p1 = await s.agenda.proporRemarcacao(
      ctxDe(conv),
      await vezDe(s, conv),
      id,
      { inicio: sp(diaDeHoje(6), "10:00") },
      2,
    );
    expect(await cancelar(m.empresa, a.ator, id)).toBe("ok");
    if (!p1.ok) {
      throw new Error("sem proposta");
    }
    expect(
      await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), p1.propostaId),
    ).toEqual({
      ok: false,
      motivo: "ja_alterado",
    });
    expect((await agendamentosDe(a, m.empresa)).map((l) => l.status)).toEqual(["cancelado"]);
    // 2. O dono aumenta a antecedência: o cancelamento proposto passa do prazo.
    const id2 = await marcarPelaSecretaria(s, m, conv, diaDeHoje(4), "11:00");
    const p2 = await s.agenda.proporCancelamento(ctxDe(conv), await vezDe(s, conv), id2, 3);
    await alterarEmpresa(m, "UPDATE public.empresas SET antecedencia_min = 10080 WHERE id = $1", [
      m.empresa,
    ]);
    if (!p2.ok) {
      throw new Error("sem proposta");
    }
    expect(
      await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), p2.propostaId),
    ).toEqual({
      ok: false,
      motivo: "fora_do_prazo",
    });
    expect((await agendamentosDe(a, m.empresa)).map((l) => l.status)).toEqual([
      "cancelado",
      "confirmado",
    ]);
    await alterarEmpresa(m, "UPDATE public.empresas SET antecedencia_min = 60 WHERE id = $1", [
      m.empresa,
    ]);
    // 3. O destino da remarcação é ocupado por outra pessoa antes do 'sim'.
    const p3 = await s.agenda.proporRemarcacao(
      ctxDe(conv),
      await vezDe(s, conv),
      id2,
      { inicio: sp(diaDeHoje(6), "15:00") },
      4,
    );
    await inserirAgendamento(a, {
      empresa: m.empresa,
      profissional: m.profissional,
      servico: m.servico,
      inicio: sp(diaDeHoje(6), "15:00"),
      fim: sp(diaDeHoje(6), "15:30"),
    });
    if (!p3.ok) {
      throw new Error("sem proposta");
    }
    expect(
      await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), p3.propostaId),
    ).toEqual({
      ok: false,
      motivo: "indisponivel",
    });
    const finais = await agendamentosDe(a, m.empresa);
    expect(finais.map((l) => l.status)).toEqual(["cancelado", "confirmado", "confirmado"]);
    expect(finais.filter((l) => l.remarcado_de_id !== null)).toHaveLength(0);
    expect(await paresSobrepostos(a, m.empresa)).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// S7 (sequencial). limite de 4 agendamentos futuros da secretária por telefone
// ---------------------------------------------------------------------------------------------

describe("S7. limite de 4 futuros da secretária por telefone", () => {
  it("o quinto é recusado na proposta e na confirmação; cancelar libera; passado e link/painel não contam", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      ids.push(await marcarPelaSecretaria(s, m, conv, diaDeHoje(3 + i), "10:00"));
    }
    expect(await propor(s, m, conv, diaDeHoje(10), "10:00")).toEqual({
      ok: false,
      motivo: "limite_agendamentos",
    });
    // Um agendamento do link e um do painel, do mesmo cliente, não entram na conta.
    await semearAgendamentoDoLink(a, m, {
      inicio: sp(diaDeHoje(11), "10:00"),
      fim: sp(diaDeHoje(11), "10:30"),
      telefone: telefoneReal(1),
    });
    expect(await propor(s, m, conv, diaDeHoje(10), "10:00")).toEqual({
      ok: false,
      motivo: "limite_agendamentos",
    });
    // Um passado da secretária (já aconteceu) também não conta: com 3 futuros, volta a caber um.
    expect(
      await s.agenda.proporCancelamento(ctxDe(conv), await vezDe(s, conv), ids[0] ?? "", 2),
    ).toMatchObject({
      ok: true,
    });
    expect(await cancelar(m.empresa, a.ator, ids[0] ?? "")).toBe("ok");
    await semearAgendamentoDaSecretaria(a, m, {
      inicio: sp(diaDeHoje(-3), "10:00"),
      fim: sp(diaDeHoje(-3), "10:30"),
      telefone: telefoneReal(1),
    });
    const novo = await proporEConfirmar(s, m, conv, diaDeHoje(10), "10:00");
    expect(novo.ok).toBe(true);
    expect(await propor(s, m, conv, diaDeHoje(12), "10:00")).toEqual({
      ok: false,
      motivo: "limite_agendamentos",
    });
    expect(
      await contar(a, m.empresa, "agendamentos", "origem = 'secretaria' AND status = 'confirmado'"),
    ).toBe(5);
  });

  it("a confirmação confere o limite de novo: duas propostas abertas em conversas do mesmo telefone, a última recusa", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    for (let i = 0; i < 3; i++) {
      await marcarPelaSecretaria(s, m, conv, diaDeHoje(3 + i), "10:00");
    }
    const p1 = await proporOk(s, m, conv, diaDeHoje(10), "10:00");
    // O telefone ganha o quarto por outra via (painel não conta; semeado como secretária conta).
    await semearAgendamentoDaSecretaria(a, m, {
      inicio: sp(diaDeHoje(12), "10:00"),
      fim: sp(diaDeHoje(12), "10:30"),
      telefone: telefoneReal(1),
    });
    expect(
      await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), p1.propostaId),
    ).toEqual({
      ok: false,
      motivo: "limite_agendamentos",
    });
    expect((await propostasDe(a, m.empresa)).at(-1)?.estado).toBe("indisponivel");
    expect(await contar(a, m.empresa, "agendamentos", "origem = 'secretaria'")).toBe(4);
  });

  it("o limite é por telefone: outro telefone marca à vontade", async () => {
    const m = await mundoSecretaria(a);
    const c1 = await conversaDe(m, 1);
    const c2 = await conversaDe(m, 2);
    for (let i = 0; i < 4; i++) {
      await marcarPelaSecretaria(s, m, c1, diaDeHoje(3 + i), "10:00");
    }
    expect(await proporEConfirmar(s, m, c2, diaDeHoje(3), "11:00")).toMatchObject({ ok: true });
  });
});

// ---------------------------------------------------------------------------------------------
// S10. R12: a secretária nunca sabe por que um horário não está livre
// ---------------------------------------------------------------------------------------------

describe("S10. R12: todo 'não' tem a mesma cara, seja qual for o motivo", () => {
  const MARCADORES = [
    "Dentista-SEGREDO",
    "Consulta do Pedro XYZ",
    "descricao-secreta",
    "obs-reservada",
  ];

  it("compromisso pessoal, agendamento, pausa, fora do expediente, serviço que não cabe e profissional inativo: mesma resposta", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const dia = diaDeHoje(4);
    await inserirBloqueio(a, {
      empresa: m.empresa,
      profissional: m.profissional,
      inicio: sp(dia, "10:00"),
      fim: sp(dia, "11:00"),
      titulo: "Dentista-SEGREDO",
      descricao: "descricao-secreta",
    });
    await inserirAgendamento(a, {
      empresa: m.empresa,
      profissional: m.profissional,
      servico: m.servico,
      inicio: sp(dia, "14:00"),
      fim: sp(dia, "14:30"),
    });
    const respostas = [];
    for (const hora of [
      "10:00",
      "10:30",
      "14:00",
      "12:00",
      "12:30",
      "08:00",
      "22:00",
      "17:45",
      "03:00",
    ]) {
      respostas.push(await propor(s, m, conv, dia, hora));
    }
    for (const r of respostas) {
      expect(r).toEqual({ ok: false, motivo: "indisponivel" });
    }
    // Profissional inativo (numa empresa sem agendamento futuro): o mesmo "indisponivel" e nenhum horário.
    const n = await mundoSecretaria(a, { nome: "Sem profissional" });
    const convN = await conversaDe(n, 1);
    await alterarEmpresa(n, "UPDATE public.profissionais SET ativo = false WHERE id = $1", [
      n.profissional,
    ]);
    expect(await propor(s, n, convN, dia, "15:00")).toEqual({ ok: false, motivo: "indisponivel" });
    expect(await s.agenda.horariosDaSecretaria(ctxDe(convN), n.servico, dia)).toEqual([]);
    expect(JSON.stringify(respostas)).not.toMatch(new RegExp(MARCADORES.join("|")));
  });

  it("a lista de horários de um dia com compromisso pessoal e a de um dia com agendamento, no mesmo horário, são idênticas", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const [d1, d2] = [diaDeHoje(4), diaDeHoje(5)] as const;
    await inserirBloqueio(a, {
      empresa: m.empresa,
      profissional: m.profissional,
      inicio: sp(d1, "10:00"),
      fim: sp(d1, "11:30"),
      titulo: "Consulta do Pedro XYZ",
      descricao: "obs-reservada",
    });
    await inserirAgendamento(a, {
      empresa: m.empresa,
      profissional: m.profissional,
      servico: m.servico,
      inicio: sp(d2, "10:00"),
      fim: sp(d2, "11:30"),
    });
    const l1 = await s.agenda.horariosDaSecretaria(ctxDe(conv), m.servico, d1);
    const l2 = await s.agenda.horariosDaSecretaria(ctxDe(conv), m.servico, d2);
    expect(l1.map((h) => h.rotulo)).toEqual(l2.map((h) => h.rotulo));
    expect(l1.map((h) => Object.keys(h).sort())).toEqual(l2.map((h) => Object.keys(h).sort()));
    expect(l1.map((h) => h.rotulo)).not.toContain("10:30");
    expect(JSON.stringify([l1, l2])).not.toMatch(new RegExp(MARCADORES.join("|")));
  });

  it("na confirmação, qualquer motivo que torne o horário indisponível dá o mesmo 'indisponivel'", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const dia = diaDeHoje(4);
    const motivos: Array<[string, () => Promise<unknown>]> = [
      [
        "profissional inativo",
        () =>
          alterarEmpresa(m, "UPDATE public.profissionais SET ativo = false WHERE id = $1", [
            m.profissional,
          ]),
      ],
      [
        "compromisso pessoal",
        () =>
          inserirBloqueio(a, {
            empresa: m.empresa,
            profissional: m.profissional,
            inicio: sp(dia, "10:00"),
            fim: sp(dia, "10:30"),
            titulo: "Dentista-SEGREDO",
          }),
      ],
      [
        "agendamento do painel",
        () =>
          marcar(m.empresa, a.ator, {
            profissionalId: m.profissional,
            servicoId: m.servico,
            inicio: sp(dia, "11:00"),
            clienteNome: "Consulta do Pedro XYZ",
          }),
      ],
      [
        "agendamento do link",
        async () => {
          await linkDe(a).marcarPeloLink(
            m.empresa,
            {
              servicoId: m.servico,
              profissionalId: m.profissional,
              inicio: sp(dia, "15:00"),
              nome: "Ana",
              telefone: telefoneReal(9),
            },
            tokenNovo(),
          );
        },
      ],
    ];
    const resultados: unknown[] = [];
    for (const [nome, fazer] of motivos) {
      const hora =
        nome === "compromisso pessoal"
          ? "10:00"
          : nome === "agendamento do painel"
            ? "11:00"
            : nome === "agendamento do link"
              ? "15:00"
              : "16:00";
      const { propostaId } = await proporOk(s, m, conv, dia, hora);
      await fazer();
      const r = await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), propostaId);
      resultados.push([nome, r]);
      expect(r, nome).toEqual({ ok: false, motivo: "indisponivel" });
      await alterarEmpresa(m, "UPDATE public.profissionais SET ativo = true WHERE id = $1", [
        m.profissional,
      ]);
    }
    expect(JSON.stringify(resultados)).not.toMatch(new RegExp(MARCADORES.join("|")));
  });

  it("a saída da secretária é só de tipos fechados: sem texto livre do banco, sem objeto de agenda", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const saidas: unknown[] = [
      await s.agenda.servicosDaSecretaria(ctxDe(conv)),
      await s.agenda.horariosDaSecretaria(ctxDe(conv), m.servico, diaDeHoje(3)),
      await propor(s, m, conv, diaDeHoje(3), "10:00"),
      await propor(s, m, conv, diaDeHoje(3), "10:07"),
      await s.agenda.agendamentosDoCliente(ctxDe(conv)),
      await s.agenda.propostaAberta(ctxDe(conv)),
    ];
    const texto = JSON.stringify(saidas);
    for (const proibido of [
      "motivo_fora",
      "ocupacao",
      "bloqueio",
      "pausa",
      "antecedencia",
      "expediente",
      "observacao",
      "descricao",
      "titulo",
    ]) {
      expect(texto, proibido).not.toContain(proibido);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// S11. cifra e dado ilegível na agenda da secretária
// ---------------------------------------------------------------------------------------------

describe("S11. cifra na confirmação: nome e telefone são decifrados e cifrados de novo; dado adulterado é recusado", () => {
  it("nome da proposta adulterado: 'dado_ilegivel' e nada é gravado (sem agendamento, sem cliente, proposta aberta)", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const { propostaId } = await proporOk(s, m, conv, diaDeHoje(4), "10:00");
    await lerComoDono(
      a,
      m.empresa,
      "UPDATE public.propostas_agendamento SET cliente_nome = set_byte(cliente_nome, 20, get_byte(cliente_nome, 20) # 255) WHERE id = $1",
      [propostaId],
    ).catch(async () => {
      // O trigger de transição não deixa mudar a proposta: suspende, mexe e religa (como o teste de envelhecer).
      await comoDonoAtor(a.dono, m.empresa, ATOR_SECRETARIA, async (c) => {
        await c.query(
          "ALTER TABLE public.propostas_agendamento DISABLE TRIGGER propostas_agendamento_1_transicao",
        );
        await c.query(
          "UPDATE public.propostas_agendamento SET cliente_nome = set_byte(cliente_nome, 20, get_byte(cliente_nome, 20) # 255) WHERE id = $1",
          [propostaId],
        );
        await c.query(
          "ALTER TABLE public.propostas_agendamento ENABLE TRIGGER propostas_agendamento_1_transicao",
        );
      });
    });
    const e = await s.agenda
      .confirmarProposta(ctxDe(conv), await vezDe(s, conv), propostaId)
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErroSecretariaAgenda);
    expect(e).toMatchObject({ codigo: "dado_ilegivel", message: "dado_ilegivel" });
    expect(await contar(a, m.empresa, "agendamentos")).toBe(0);
    expect(await contar(a, m.empresa, "clientes")).toBe(0);
    expect((await propostasDe(a, m.empresa))[0]?.estado).toBe("aberta");
  });

  it("bytes de outro campo (o telefone da conversa) no lugar do nome da proposta: 'dado_ilegivel'", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const { propostaId } = await proporOk(s, m, conv, diaDeHoje(4), "10:00");
    await comoDonoAtor(a.dono, m.empresa, ATOR_SECRETARIA, async (c) => {
      await c.query(
        "ALTER TABLE public.propostas_agendamento DISABLE TRIGGER propostas_agendamento_1_transicao",
      );
      await c.query(
        `UPDATE public.propostas_agendamento p SET cliente_nome = cv.telefone
           FROM public.conversas cv WHERE p.id = $1 AND cv.id = p.conversa_id`,
        [propostaId],
      );
      await c.query(
        "ALTER TABLE public.propostas_agendamento ENABLE TRIGGER propostas_agendamento_1_transicao",
      );
    });
    await expect(
      s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), propostaId),
    ).rejects.toMatchObject({
      codigo: "dado_ilegivel",
    });
    expect(await contar(a, m.empresa, "agendamentos")).toBe(0);
  });

  it("telefone da conversa adulterado: 'dado_ilegivel' ao confirmar a marcação", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const { propostaId } = await proporOk(s, m, conv, diaDeHoje(4), "10:00");
    await lerComoDono(
      a,
      m.empresa,
      "UPDATE public.conversas SET telefone = set_byte(telefone, 25, get_byte(telefone, 25) # 255) WHERE id = $1",
      [conv.id],
    );
    await expect(
      s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), propostaId),
    ).rejects.toMatchObject({
      codigo: "dado_ilegivel",
    });
    expect(await contar(a, m.empresa, "agendamentos")).toBe(0);
  });

  it("os campos novos de agendamento e cliente ficam cifrados com o campo certo (não com o da proposta)", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    await marcarPelaSecretaria(s, m, conv, diaDeHoje(4), "10:00", { nome: "João Pedro Álvares" });
    const [ag] = await agendamentosDe(a, m.empresa);
    const [cli] = await clientesDe(a, m.empresa);
    const [prop] = await propostasDe(a, m.empresa);
    expect(ag?.cliente_nome.includes(Buffer.from("João"))).toBe(false);
    expect(cli?.nome.includes(Buffer.from("João"))).toBe(false);
    expect(prop?.cliente_nome?.includes(Buffer.from("João"))).toBe(false);
    // Cada campo só abre com o seu nome: tentar com o campo da proposta falha.
    expect(() =>
      decifradoDeTeste(
        m.empresa,
        "propostas_agendamento.cliente_nome",
        ag?.cliente_nome ?? Buffer.alloc(0),
      ),
    ).toThrow();
    expect(
      decifradoDeTeste(
        m.empresa,
        "propostas_agendamento.cliente_nome",
        prop?.cliente_nome ?? Buffer.alloc(0),
      ),
    ).toBe("João Pedro Álvares");
    expect(decifradoDeTeste(m.empresa, "clientes.nome", cli?.nome ?? Buffer.alloc(0))).toBe(
      "João Pedro Álvares",
    );
    expect(ATOR_LINK_PUBLICO).not.toBe(ATOR_SECRETARIA);
  });
});

// Reexporta para os testes de concorrência não repetirem o mundo da cifra: nada aqui.
void erroDe;

// ---------------------------------------------------------------------------------------------
// A vez do turno protege toda gravação da agenda
// ---------------------------------------------------------------------------------------------

describe("S12. a vez do turno: propor e confirmar só gravam com a vez do turno, vigente e conversa ativa", () => {
  const perdida = { codigo: "vez_perdida" };

  /** Quantas linhas as tabelas que a agenda toca têm agora. */
  const retrato = async (m: MundoLink) => ({
    agendamentos: await contar(a, m.empresa, "agendamentos"),
    clientes: await contar(a, m.empresa, "clientes"),
    propostas: (await propostasDe(a, m.empresa)).map((p) => [p.id, p.estado]),
  });

  it("turno vencido (mais de 3 minutos): marcar, remarcar, cancelar e confirmar lançam vez_perdida e nada é gravado", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const feito = await marcarPelaSecretaria(s, m, conv, diaDeHoje(5), "10:00");
    const aberta = await proporOk(s, m, conv, diaDeHoje(6), "10:00");
    const vez = await vezDe(s, conv);
    const antes = await retrato(m);
    // Dentro dos 3 minutos ainda vale.
    await envelhecerVez(a, m.empresa, conv.id, 2);
    expect(await propor(s, m, conv, diaDeHoje(6), "11:00")).toMatchObject({ ok: true });
    const depoisDe2 = await retrato(m);
    await envelhecerVez(a, m.empresa, conv.id, 2); // agora são 4 minutos
    await expect(propor(s, m, conv, diaDeHoje(7), "10:00")).rejects.toMatchObject(perdida);
    await expect(
      s.agenda.proporRemarcacao(ctxDe(conv), vez, feito, { inicio: sp(diaDeHoje(8), "10:00") }, 5),
    ).rejects.toMatchObject(perdida);
    await expect(s.agenda.proporCancelamento(ctxDe(conv), vez, feito, 5)).rejects.toMatchObject(
      perdida,
    );
    const aberta2 = (await propostasDe(a, m.empresa)).find((p) => p.estado === "aberta");
    await expect(
      s.agenda.confirmarProposta(ctxDe(conv), vez, aberta2?.id ?? aberta.propostaId),
    ).rejects.toMatchObject(perdida);
    expect(await retrato(m)).toEqual(depoisDe2);
    expect(depoisDe2.agendamentos).toBe(antes.agendamentos);
    expect(depoisDe2.clientes).toBe(antes.clientes);
    expect((await propostasDe(a, m.empresa)).filter((p) => p.estado === "aberta")).toHaveLength(1);
  });

  it("turno vencido na confirmação da primeira marcação: nenhum agendamento, nenhum cliente novo, a proposta segue aberta", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const { propostaId } = await proporOk(s, m, conv, diaDeHoje(5), "10:00");
    await envelhecerVez(a, m.empresa, conv.id, 4);
    await expect(
      s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), propostaId),
    ).rejects.toMatchObject(perdida);
    expect(await contar(a, m.empresa, "agendamentos")).toBe(0);
    expect(await contar(a, m.empresa, "clientes")).toBe(0);
    expect((await propostasDe(a, m.empresa)).map((p) => p.estado)).toEqual(["aberta"]);
    expect((await s.conversas.lerConversa(m.empresa, conv.id))?.clienteId).toBeNull();
  });

  it("turno trocado: quem tinha a vez antes não grava mais; o novo dono da vez grava", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const { propostaId } = await proporOk(s, m, conv, diaDeHoje(5), "10:00");
    const antiga = await vezDe(s, conv);
    await envelhecerVez(a, m.empresa, conv.id, 4);
    const nova = await s.conversas.pegarVez(m.empresa, conv.id);
    expect(nova).not.toBeNull();
    if (nova === null) {
      throw new Error("sem vez");
    }
    expect(nova.turnoId).not.toBe(antiga.turnoId);
    await expect(
      s.agenda.proporMarcacao(
        ctxDe(conv),
        antiga,
        {
          servicoId: m.servico,
          profissionalId: m.profissional,
          inicio: sp(diaDeHoje(6), "10:00"),
          nomeCliente: "Maria",
        },
        2,
      ),
    ).rejects.toMatchObject(perdida);
    await expect(s.agenda.confirmarProposta(ctxDe(conv), antiga, propostaId)).rejects.toMatchObject(
      perdida,
    );
    expect(await contar(a, m.empresa, "agendamentos")).toBe(0);
    expect(await contar(a, m.empresa, "clientes")).toBe(0);
    const ok = await s.agenda.confirmarProposta(ctxDe(conv), nova, propostaId);
    expect(ok).toMatchObject({ ok: true, repetido: false });
    expect(await contar(a, m.empresa, "agendamentos")).toBe(1);
  });

  it("vez solta ou de outra conversa, de outra empresa ou com turno inválido: vez_perdida, sem gravar", async () => {
    const m = await mundoSecretaria(a);
    const outraEmpresa = await mundoSecretaria(a, { nome: "Outra" });
    const conv = await conversaDe(m, 1);
    const outra = await conversaDe(m, 2);
    const { propostaId } = await proporOk(s, m, conv, diaDeHoje(5), "10:00");
    const vez = await vezDe(s, conv);
    const vezOutra = await vezDe(s, outra);
    const formas = [
      vezOutra, // de outra conversa
      { ...vez, empresaId: outraEmpresa.empresa }, // de outra empresa
      { ...vez, turnoId: "nao-e-uuid" },
      { ...vez, turnoId: "0198d3a0-0000-7000-8000-00000000abcd" }, // turno que não é o da conversa
    ];
    for (const forma of formas) {
      await expect(
        s.agenda.confirmarProposta(ctxDe(conv), forma, propostaId),
      ).rejects.toMatchObject(perdida);
      await expect(
        s.agenda.proporCancelamento(ctxDe(conv), forma, propostaId, 3),
      ).rejects.toMatchObject(perdida);
    }
    // Vez solta (`soltarVez`): a conversa fica sem turno.
    expect(await s.conversas.soltarVez(vez)).toBe(true);
    await expect(s.agenda.confirmarProposta(ctxDe(conv), vez, propostaId)).rejects.toMatchObject(
      perdida,
    );
    expect(await contar(a, m.empresa, "agendamentos")).toBe(0);
    expect(await contar(a, m.empresa, "clientes")).toBe(0);
    expect((await propostasDe(a, m.empresa)).map((p) => p.estado)).toEqual(["aberta"]);
  });

  it("a conversa chama o dono entre propor e confirmar: confirmar recusa e nada é gravado (R8)", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const { propostaId } = await proporOk(s, m, conv, diaDeHoje(5), "10:00");
    await chamarDonoDe(m, conv.id);
    expect((await s.conversas.lerConversa(m.empresa, conv.id))?.estado).toBe("precisa_do_dono");
    await expect(
      s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), propostaId),
    ).rejects.toMatchObject(perdida);
    expect(await contar(a, m.empresa, "agendamentos")).toBe(0);
    expect(await contar(a, m.empresa, "clientes")).toBe(0);
    expect((await propostasDe(a, m.empresa)).map((p) => p.estado)).toEqual(["aberta"]);
    // O dono libera e a mesma vez volta a valer.
    expect(await s.conversas.liberarConversa(m.empresa, conv.id, a.ator)).toBe(true);
    expect(
      await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), propostaId),
    ).toMatchObject({ ok: true });
  });

  it("entrada inválida segue dado_invalido sem exigir a vez (nada é gravado de um jeito ou de outro)", async () => {
    const m = await mundoSecretaria(a);
    const conv = await conversaDe(m, 1);
    const vez = await vezDe(s, conv);
    await envelhecerVez(a, m.empresa, conv.id, 4);
    expect(await s.agenda.proporCancelamento(ctxDe(conv), vez, "ruim", 1)).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(await s.agenda.confirmarProposta(ctxDe(conv), vez, "ruim")).toEqual({
      ok: false,
      motivo: "nao_encontrada",
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Empresa inativa e contexto forjado nas leituras
// ---------------------------------------------------------------------------------------------

describe("S13. empresa inativa: a secretária não lista nem grava nada na agenda", () => {
  it("propor recusa, confirmar vira 'indisponivel' sem agendamento nem cliente novo, e as listas vêm vazias", async () => {
    const m = await mundoSecretaria(a);
    const antiga = await conversaDe(m, 1);
    const nova = await conversaDe(m, 2);
    const feito = await marcarPelaSecretaria(s, m, antiga, diaDeHoje(5), "10:00");
    const { propostaId } = await proporOk(s, m, nova, diaDeHoje(6), "10:00", { nome: "Joana" });
    const abertaAntiga = await proporOk(s, m, antiga, diaDeHoje(7), "10:00", { seq: 2 });
    expect(await s.agenda.servicosDaSecretaria(ctxDe(nova))).not.toEqual([]);
    expect(await s.agenda.horariosDaSecretaria(ctxDe(nova), m.servico, diaDeHoje(3))).not.toEqual(
      [],
    );
    await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query("UPDATE public.empresas SET ativo = false WHERE id = $1", [m.empresa]),
    );
    const invalido = { ok: false, motivo: "dado_invalido" } as const;
    expect(await propor(s, m, nova, diaDeHoje(6), "11:00", { seq: 3 })).toEqual(invalido);
    expect(
      await s.agenda.proporCancelamento(ctxDe(antiga), await vezDe(s, antiga), feito, 3),
    ).toEqual(invalido);
    expect(
      await s.agenda.proporRemarcacao(
        ctxDe(antiga),
        await vezDe(s, antiga),
        feito,
        { inicio: sp(diaDeHoje(8), "10:00") },
        3,
      ),
    ).toEqual(invalido);
    expect(await s.agenda.servicosDaSecretaria(ctxDe(nova))).toEqual([]);
    expect(await s.agenda.horariosDaSecretaria(ctxDe(nova), m.servico, diaDeHoje(3))).toEqual([]);
    // Confirmar: a proposta de uma cliente que ainda nem tem cadastro e a de remarcar/marcar da outra.
    expect(await s.agenda.confirmarProposta(ctxDe(nova), await vezDe(s, nova), propostaId)).toEqual(
      {
        ok: false,
        motivo: "indisponivel",
      },
    );
    expect(
      await s.agenda.confirmarProposta(
        ctxDe(antiga),
        await vezDe(s, antiga),
        abertaAntiga.propostaId,
      ),
    ).toEqual({ ok: false, motivo: "indisponivel" });
    expect(await contar(a, m.empresa, "agendamentos")).toBe(1);
    expect(await contar(a, m.empresa, "clientes")).toBe(1);
    expect(await clientePorTelefone(m.empresa, telefoneReal(2))).toBeNull();
    const estados = new Map((await propostasDe(a, m.empresa)).map((p) => [p.id, p.estado]));
    expect(estados.get(propostaId)).toBe("indisponivel");
    expect(estados.get(abertaAntiga.propostaId)).toBe("indisponivel");
    expect((await s.conversas.lerConversa(m.empresa, nova.id))?.clienteId).toBeNull();
  });
});

describe("S14. leituras com contexto forjado: a conversa tem de valer, como nas gravações", () => {
  it("conversa de outra empresa, inexistente, com outro telefone, fechada ou que chamou o dono: lista vazia", async () => {
    const A = await mundoSecretaria(a, { nome: "A" });
    const B = await mundoSecretaria(a, { nome: "B" });
    const dona = await conversaDe(A, 1);
    const ctx = ctxDe(dona);
    expect((await s.agenda.servicosDaSecretaria(ctx)).length).toBeGreaterThan(0);
    expect(
      (await s.agenda.horariosDaSecretaria(ctx, A.servico, diaDeHoje(3))).length,
    ).toBeGreaterThan(0);
    const forjados: ContextoConversa[] = [
      { ...ctx, empresaId: B.empresa }, // a conversa é da empresa A
      { ...ctx, conversaId: "0198d3a0-0000-7000-8000-00000000abcd" },
      { ...ctx, conversaId: "ruim" },
      { ...ctx, telefoneIndice: Buffer.alloc(32, 7) },
      { ...ctx, telefoneIndice: Buffer.alloc(5) },
    ];
    for (const f of forjados) {
      expect(await s.agenda.servicosDaSecretaria(f)).toEqual([]);
      expect(await s.agenda.horariosDaSecretaria(f, B.servico, diaDeHoje(3))).toEqual([]);
      expect(await s.agenda.horariosDaSecretaria(f, A.servico, diaDeHoje(3))).toEqual([]);
    }
    // Janela de 24 horas vencida e conversa que chamou o dono: a lista também some (como a gravação).
    const velha = await conversaDe(A, 2);
    await deslocarJanela(a, A.empresa, velha.id, 25);
    expect(await s.agenda.servicosDaSecretaria(ctxDe(velha))).toEqual([]);
    expect(await s.agenda.horariosDaSecretaria(ctxDe(velha), A.servico, diaDeHoje(3))).toEqual([]);
    const chamada = await conversaDe(A, 3);
    await chamarDonoDe(A, chamada.id);
    expect(await s.agenda.servicosDaSecretaria(ctxDe(chamada))).toEqual([]);
    expect(await s.agenda.horariosDaSecretaria(ctxDe(chamada), A.servico, diaDeHoje(3))).toEqual(
      [],
    );
  });
});
