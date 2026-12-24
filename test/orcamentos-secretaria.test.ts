import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ErroSecretariaOrcamentos } from "../src/db/secretaria-orcamentos.ts";
import { ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  decifradoDeTeste,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  semearEmpresa,
  semearServico,
} from "./ajudantes/agenda.ts";
import { agendamentosDe } from "./ajudantes/link-marcacao.ts";
import {
  abrirConversaOrc,
  apagarPasta,
  aprovarComoDono,
  auditoriaDe,
  type CenaOrc,
  cenaOrcamentos,
  contaDeDono,
  definirConfig,
  definirRegras,
  envelhecerOrcamento,
  mensagensDe,
  type Orcamentos,
  orcamentoDoBanco,
  orcamentosDe,
  orcamentosDoBanco,
  pngDe,
  rotuloDeHoje,
  semearPedido,
  semearServicoOrc,
  vencerPrazo,
} from "./ajudantes/orcamentos.ts";
import {
  avisosDe,
  confirmar,
  contar,
  ctxDe,
  deslocarJanela,
  lerComoDono,
  propor,
  proporOk,
  propostasDe,
  type Secretaria,
  secretariaDe,
  telefoneTeste,
  vezDe,
} from "./ajudantes/secretaria.ts";

let a: Ambiente;
let s: Secretaria;
let o: Orcamentos;

beforeAll(async () => {
  a = await abrirAmbiente(8);
  s = secretariaDe(a);
  o = await orcamentosDe(a);
});
afterAll(async () => {
  await apagarPasta(o);
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const cena = (regras?: { desconto?: number; limite?: number | null; validade?: number }) =>
  cenaOrcamentos(a, s, regras);

/** Pede um orçamento de Mechas (as duas respostas certas) e devolve o id. */
async function pedirMechas(c: CenaOrc): Promise<string> {
  const r = await o.sec.pedirOrcamento(ctxDe(c.conv), await vezDe(s, c.conv), {
    servicoId: c.mechas,
    descricao: "Quero mechas californianas",
    respostas: ["Loiro mel", "Nunca fiz química"],
  });
  if (!r.ok) {
    throw new Error(`pedido recusado: ${r.motivo}`);
  }
  return r.orcamentoId;
}

/** Pede, o dono aprova e o cliente aceita: devolve o id do orçamento aceito. */
async function aceitarMechas(c: CenaOrc, valor = 35_000): Promise<string> {
  const id = await pedirMechas(c);
  await aprovarComoDono(a, c.empresa, id, c.conta, { valor });
  const r = await o.sec.responderOrcamento(
    ctxDe(c.conv),
    await vezDe(s, c.conv),
    id,
    "aceito",
    true,
  );
  if (!r.ok) {
    throw new Error(`aceite recusado: ${r.motivo}`);
  }
  return id;
}

// ---------------------------------------------------------------------------------------------
// OA10. pedirOrcamento
// ---------------------------------------------------------------------------------------------

describe("OA10. pedirOrcamento", () => {
  it("serviço sob orçamento: grava o pedido esperando o dono, cifrado, com o aviso para o dono", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    const l = await orcamentoDoBanco(a, c.empresa, id);
    expect(l).toMatchObject({
      origem: "pedido",
      servico_id: c.mechas,
      tipo_preco: "sob_orcamento",
      preco_tabela_centavos: 123_400,
      estado: "esperando_dono",
      valor_centavos: null,
      valido_ate: null,
      aprovado_por: null,
      teste: true,
    });
    expect(l.telefone_indice.equals(c.conv.telefoneIndice)).toBe(true);
    expect(decifradoDeTeste(c.empresa, "orcamentos.descricao", l.descricao as Buffer)).toBe(
      "Quero mechas californianas",
    );
    const respostas = JSON.parse(
      decifradoDeTeste(c.empresa, "orcamentos.respostas", l.respostas as Buffer),
    );
    expect(respostas).toEqual([
      { pergunta: "Qual a cor desejada?", resposta: "Loiro mel" },
      { pergunta: "Já tem química no cabelo?", resposta: "Nunca fiz química" },
    ]);
    const avisos = (await avisosDe(a, c.empresa)).filter((x) => x.tipo === "orcamento");
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toMatchObject({
      conversa_id: c.conv.id,
      motivo: "orcamento",
      resolvido_em: null,
    });
  });

  it("serviço 'a partir de' com a resposta da pergunta", async () => {
    const c = await cena();
    const r = await o.sec.pedirOrcamento(ctxDe(c.conv), await vezDe(s, c.conv), {
      servicoId: c.progressiva,
      descricao: "Cabelo bem comprido",
      respostas: ["Até a cintura"],
    });
    expect(r).toMatchObject({ ok: true, fotosLigadas: 0 });
    const l = (await orcamentosDoBanco(a, c.empresa))[0];
    expect(l?.tipo_preco).toBe("a_partir_de");
    expect(l?.preco_tabela_centavos).toBe(18_000);
  });

  it("pedido especial, sem serviço: sem tipo, sem preço de tabela e sem perguntas", async () => {
    const c = await cena();
    const r = await o.sec.pedirOrcamento(ctxDe(c.conv), await vezDe(s, c.conv), {
      descricao: "Pacote para casamento com 6 pessoas",
      respostas: [],
    });
    expect(r.ok).toBe(true);
    const l = (await orcamentosDoBanco(a, c.empresa))[0];
    expect(l).toMatchObject({
      servico_id: null,
      tipo_preco: null,
      preco_tabela_centavos: null,
      respostas: null,
    });
    const pedidoNulo = await o.sec.pedirOrcamento(ctxDe(c.conv), await vezDe(s, c.conv), {
      servicoId: null,
      descricao: "Outro pacote",
      respostas: [],
    });
    expect(pedidoNulo.ok).toBe(true);
  });

  it("serviço de preço fixo: preco_de_tabela, e nada é gravado", async () => {
    const c = await cena();
    const r = await o.sec.pedirOrcamento(ctxDe(c.conv), await vezDe(s, c.conv), {
      servicoId: c.corte,
      descricao: "Quero um desconto",
      respostas: [],
    });
    expect(r).toEqual({ ok: false, motivo: "preco_de_tabela" });
    expect(await contar(a, c.empresa, "orcamentos")).toBe(0);
    expect((await avisosDe(a, c.empresa)).filter((x) => x.tipo === "orcamento")).toHaveLength(0);
  });

  it("serviço que não existe, desativado, de outra empresa ou com id torto: servico_nao_encontrado (R2)", async () => {
    const c = await cena();
    const outra = await semearEmpresa(a, { nome: "Outra" });
    const deOutra = await semearServicoOrc(a, outra, {
      nome: "Mechas B",
      tipoPreco: "sob_orcamento",
    });
    const desativado = await semearServicoOrc(a, c.empresa, {
      nome: "Antigo",
      tipoPreco: "sob_orcamento",
      ativo: false,
    });
    const vez = await vezDe(s, c.conv);
    for (const servicoId of [randomUUID(), deOutra, desativado, "não é um id", "' OR 1=1 --"]) {
      const r = await o.sec.pedirOrcamento(ctxDe(c.conv), vez, {
        servicoId,
        descricao: "x",
        respostas: [],
      });
      expect(r, servicoId).toEqual({ ok: false, motivo: "servico_nao_encontrado" });
    }
    expect(await contar(a, c.empresa, "orcamentos")).toBe(0);
  });

  it("respostas: faltam_respostas lista as perguntas que faltam; sobrando ou vazia é dado_invalido", async () => {
    const c = await cena();
    const vez = await vezDe(s, c.conv);
    const ctx = ctxDe(c.conv);
    expect(
      await o.sec.pedirOrcamento(ctx, vez, { servicoId: c.mechas, descricao: "x", respostas: [] }),
    ).toEqual({
      ok: false,
      motivo: "faltam_respostas",
      faltam: ["Qual a cor desejada?", "Já tem química no cabelo?"],
    });
    expect(
      await o.sec.pedirOrcamento(ctx, vez, {
        servicoId: c.mechas,
        descricao: "x",
        respostas: ["Loiro"],
      }),
    ).toEqual({ ok: false, motivo: "faltam_respostas", faltam: ["Já tem química no cabelo?"] });
    for (const respostas of [
      ["a", "b", "c"],
      ["a", ""],
      ["a", "   "],
      ["a", "x".repeat(501)],
    ]) {
      const r = await o.sec.pedirOrcamento(ctx, vez, {
        servicoId: c.mechas,
        descricao: "x",
        respostas,
      });
      expect(r, JSON.stringify(respostas).slice(0, 30)).toEqual({
        ok: false,
        motivo: "dado_invalido",
      });
    }
    // Pedido especial não tem perguntas: resposta sobrando é inválida.
    expect(await o.sec.pedirOrcamento(ctx, vez, { descricao: "x", respostas: ["algo"] })).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(await contar(a, c.empresa, "orcamentos")).toBe(0);
  });

  it("descrição vazia, só espaços, com caractere de controle ou com mais de 1.000 letras é dado_invalido", async () => {
    const c = await cena();
    const vez = await vezDe(s, c.conv);
    for (const descricao of ["", "   ", "a\u0000b", "a".repeat(1001)]) {
      const r = await o.sec.pedirOrcamento(ctxDe(c.conv), vez, { descricao, respostas: [] });
      expect(r).toEqual({ ok: false, motivo: "dado_invalido" });
    }
    const ok = await o.sec.pedirOrcamento(ctxDe(c.conv), vez, {
      descricao: "a".repeat(1000),
      respostas: [],
    });
    expect(ok.ok).toBe(true);
  });

  it("no máximo 3 pedidos esperando o dono por telefone; outro telefone e depois de cancelar seguem livres", async () => {
    const c = await cena();
    const vez = await vezDe(s, c.conv);
    const ids: string[] = [];
    for (let i = 1; i <= 3; i += 1) {
      const r = await o.sec.pedirOrcamento(ctxDe(c.conv), vez, {
        descricao: `Pedido ${i}`,
        respostas: [],
      });
      expect(r.ok).toBe(true);
      if (r.ok) {
        ids.push(r.orcamentoId);
      }
    }
    expect(
      await o.sec.pedirOrcamento(ctxDe(c.conv), vez, { descricao: "Pedido 4", respostas: [] }),
    ).toEqual({
      ok: false,
      motivo: "limite_orcamentos",
    });
    expect(await contar(a, c.empresa, "orcamentos")).toBe(3);
    // Outro telefone da mesma empresa não é afetado.
    const outra = await abrirConversaOrc(s, c.empresa, { telefone: telefoneTeste(2) });
    const deOutro = await o.sec.pedirOrcamento(ctxDe(outra), await vezDe(s, outra), {
      descricao: "Pedido do outro",
      respostas: [],
    });
    expect(deOutro.ok).toBe(true);
    // O dono não vai orçar um: a vaga volta.
    await comoDonoAtor(a.dono, c.empresa, c.conta, (cx) =>
      cx.query(
        "UPDATE public.orcamentos SET estado = 'cancelado', cancelado_por = $2 WHERE id = $1",
        [ids[0], c.conta],
      ),
    );
    const volta = await o.sec.pedirOrcamento(ctxDe(c.conv), vez, {
      descricao: "Pedido 5",
      respostas: [],
    });
    expect(volta.ok).toBe(true);
  });

  it("liga ao pedido as fotos soltas da conversa, uma vez só", async () => {
    const c = await cena();
    const f1 = await o.sec.gravarMensagemComFoto(c.empresa, c.conv.id, "Olha meu cabelo", {
      bytes: pngDe(),
    });
    const f2 = await o.sec.gravarMensagemComFoto(c.empresa, c.conv.id, "E de lado", {
      bytes: pngDe(80),
    });
    expect(f1.ok && f2.ok).toBe(true);
    const r = await o.sec.pedirOrcamento(ctxDe(c.conv), await vezDe(s, c.conv), {
      descricao: "Mechas",
      servicoId: c.mechas,
      respostas: ["Loiro", "Não"],
    });
    expect(r).toMatchObject({ ok: true, fotosLigadas: 2 });
    const r2 = await o.sec.pedirOrcamento(ctxDe(c.conv), await vezDe(s, c.conv), {
      descricao: "Outro pedido",
      respostas: [],
    });
    expect(r2).toMatchObject({ ok: true, fotosLigadas: 0 });
    const ligadas = await lerComoDono<{ orcamento_id: string }>(
      a,
      c.empresa,
      "SELECT orcamento_id FROM public.fotos_orcamento",
    );
    expect(new Set(ligadas.map((x) => x.orcamento_id)).size).toBe(1);
  });

  it("a vez perdida, a conversa calada (R8) e o contexto forjado não gravam nada", async () => {
    const c = await cena();
    const outraConv = await abrirConversaOrc(s, c.empresa, { telefone: telefoneTeste(2) });
    const vezDaOutra = await vezDe(s, outraConv);
    const dados = { descricao: "x", respostas: [] as string[] };
    // A vez de outra conversa não vale aqui.
    await expect(o.sec.pedirOrcamento(ctxDe(c.conv), vezDaOutra, dados)).rejects.toMatchObject({
      codigo: "vez_perdida",
    });
    // Contexto com o telefone de outra pessoa: recusado como dado inválido, sem gravar.
    const forjado = { ...ctxDe(c.conv), telefoneIndice: outraConv.telefoneIndice };
    expect(await o.sec.pedirOrcamento(forjado, await vezDe(s, c.conv), dados)).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    // Conversa calada (precisa do dono): ninguém grava mais nada nela.
    const vez = await vezDe(s, c.conv);
    expect(await s.conversas.chamarDono(vez, { motivo: "outro" })).toMatchObject({ ok: true });
    await expect(o.sec.pedirOrcamento(ctxDe(c.conv), vez, dados)).rejects.toMatchObject({
      codigo: "vez_perdida",
    });
    expect(await contar(a, c.empresa, "orcamentos")).toBe(0);
  });

  it("janela de 24 h fechada: nada é gravado", async () => {
    const c = await cena();
    const vez = await vezDe(s, c.conv);
    await deslocarJanela(a, c.empresa, c.conv.id, 30);
    const r = await o.sec.pedirOrcamento(ctxDe(c.conv), vez, { descricao: "x", respostas: [] });
    expect(r).toEqual({ ok: false, motivo: "dado_invalido" });
    expect(await contar(a, c.empresa, "orcamentos")).toBe(0);
  });

  it("o erro inesperado é fechado e não carrega texto do cliente", async () => {
    const c = await cena();
    const vez = await vezDe(s, c.conv);
    const erro = (await o.sec
      .pedirOrcamento(
        ctxDe(c.conv),
        { ...vez, turnoId: randomUUID() },
        { descricao: "SEGREDO-DA-CLIENTE", respostas: [] },
      )
      .catch((e: unknown) => e)) as ErroSecretariaOrcamentos;
    expect(erro.codigo).toBe("vez_perdida");
    expect(String(erro.message)).not.toContain("SEGREDO-DA-CLIENTE");
    expect(JSON.stringify(erro)).not.toContain("SEGREDO-DA-CLIENTE");
  });
});

// ---------------------------------------------------------------------------------------------
// OA11. aplicarDesconto (R4, R18)
// ---------------------------------------------------------------------------------------------

describe("OA11. aplicarDesconto", () => {
  it("dentro da regra: a conta é do backend (10 % de R$ 50,00 = R$ 45,00), enviado na hora e com validade", async () => {
    const c = await cena();
    const r = await o.sec.aplicarDesconto(ctxDe(c.conv), await vezDe(s, c.conv), c.corte, 10);
    expect(r).toMatchObject({
      ok: true,
      situacao: "enviado",
      precoCentavos: 5000,
      percentual: 10,
      valorCentavos: 4500,
    });
    if (!r.ok || r.situacao !== "enviado") {
      throw new Error("esperava enviado");
    }
    expect(r.validoAte.getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);
    expect(r.validoAteRotulo).toMatch(/^\d{2}\/\d{2}$/);
    const l = await orcamentoDoBanco(a, c.empresa, r.orcamentoId);
    expect(l).toMatchObject({
      origem: "desconto",
      estado: "enviado",
      valor_centavos: 4500,
      percentual_pedido: 10,
      preco_tabela_centavos: 5000,
      aprovado_por: null,
      descricao: null,
    });
    // Dentro da regra, ninguém precisa avisar o dono.
    expect((await avisosDe(a, c.empresa)).filter((x) => x.tipo === "orcamento")).toHaveLength(0);
  });

  it("R$ 49,99 com 7 %: valor 4650 (o piso é a favor do negócio)", async () => {
    const c = await cena();
    const s4999 = await semearServicoOrc(a, c.empresa, { nome: "Quebrado", precoCentavos: 4999 });
    const r = await o.sec.aplicarDesconto(ctxDe(c.conv), await vezDe(s, c.conv), s4999, 7);
    expect(r).toMatchObject({ ok: true, situacao: "enviado", valorCentavos: 4650 });
  });

  it("R$ 1.000.000,00 com 100 % (máximo 100 %, sem limite): vai ao dono, sem valor, sem estouro", async () => {
    const c = await cena({ desconto: 100, limite: null });
    const gigante = await semearServicoOrc(a, c.empresa, {
      nome: "Gigante",
      precoCentavos: 100_000_000,
    });
    const r = await o.sec.aplicarDesconto(ctxDe(c.conv), await vezDe(s, c.conv), gigante, 100);
    expect(r).toMatchObject({ ok: true, situacao: "esperando_dono" });
    expect(r).not.toHaveProperty("valorCentavos");
  });

  // Fatia 2.1c-1 (MP-Z2): desconto que zera o preço vai ao dono (decisão 7).
  it("MP-Z2 R$ 50,00 com 100 %: esperando_dono, valor nulo, percentual 100, com aviso 'desconto'", async () => {
    const c = await cena({ desconto: 100, limite: null });
    const r = await o.sec.aplicarDesconto(ctxDe(c.conv), await vezDe(s, c.conv), c.corte, 100);
    expect(r).toMatchObject({ ok: true, situacao: "esperando_dono" });
    const pedido = await orcamentoDoBanco(a, c.empresa, (r as { orcamentoId: string }).orcamentoId);
    expect(pedido).toMatchObject({ estado: "esperando_dono", percentual_pedido: 100 });
    expect(pedido.valor_centavos).toBeNull();
    const avisos = (await avisosDe(a, c.empresa)).filter((x) => x.tipo === "orcamento");
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toMatchObject({ motivo: "desconto", conversa_id: c.conv.id });
  });

  it("MP-Z2 R$ 50,00 com 99 % (mesmo máximo): enviado com valor 50", async () => {
    const c = await cena({ desconto: 100, limite: null });
    const r = await o.sec.aplicarDesconto(ctxDe(c.conv), await vezDe(s, c.conv), c.corte, 99);
    expect(r).toMatchObject({ ok: true, situacao: "enviado", valorCentavos: 50 });
  });

  it("MP-Z2 serviço de preço 0 com 10 %: esperando_dono (o valor não sobra)", async () => {
    const c = await cena({ desconto: 10, limite: null });
    const gratis = await semearServicoOrc(a, c.empresa, { nome: "Gratis", precoCentavos: 0 });
    const r = await o.sec.aplicarDesconto(ctxDe(c.conv), await vezDe(s, c.conv), gratis, 10);
    expect(r).toMatchObject({ ok: true, situacao: "esperando_dono" });
  });

  it("acima do máximo: vai ao dono, sem valor, com aviso 'desconto' (R4)", async () => {
    const c = await cena();
    const r = await o.sec.aplicarDesconto(ctxDe(c.conv), await vezDe(s, c.conv), c.corte, 11);
    expect(r).toMatchObject({ ok: true, situacao: "esperando_dono" });
    if (!r.ok) {
      throw new Error("esperava ok");
    }
    const l = await orcamentoDoBanco(a, c.empresa, r.orcamentoId);
    expect(l).toMatchObject({
      estado: "esperando_dono",
      valor_centavos: null,
      percentual_pedido: 11,
    });
    const avisos = (await avisosDe(a, c.empresa)).filter((x) => x.tipo === "orcamento");
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toMatchObject({ motivo: "desconto", conversa_id: c.conv.id });
  });

  it("dentro do máximo mas com valor acima do limite do dono: também vai ao dono", async () => {
    const c = await cena();
    const caro = await semearServicoOrc(a, c.empresa, { nome: "Caro", precoCentavos: 40_000 });
    const r = await o.sec.aplicarDesconto(ctxDe(c.conv), await vezDe(s, c.conv), caro, 5);
    expect(r).toMatchObject({ ok: true, situacao: "esperando_dono" });
    // No limite exato (R$ 300,00) ainda passa pela regra: R$ 333,34 com 10 % dá R$ 300,01 (acima).
    const noLimite = await semearServicoOrc(a, c.empresa, {
      nome: "NoLimite",
      precoCentavos: 33_334,
    });
    const r2 = await o.sec.aplicarDesconto(ctxDe(c.conv), await vezDe(s, c.conv), noLimite, 10);
    expect(r2).toMatchObject({ ok: true, situacao: "esperando_dono" });
    const igual = await semearServicoOrc(a, c.empresa, { nome: "Igual", precoCentavos: 33_333 });
    const r3 = await o.sec.aplicarDesconto(ctxDe(c.conv), await vezDe(s, c.conv), igual, 10);
    // 33.333 - piso(3.333,3) = 30.000: exatamente o limite, dentro da regra.
    expect(r3).toMatchObject({ ok: true, situacao: "enviado", valorCentavos: 30_000 });
  });

  it("o máximo do serviço vale no lugar do da empresa (menor ou maior), e 0 no serviço tira o desconto", async () => {
    const c = await cena({ desconto: 10, limite: null });
    const vez = await vezDe(s, c.conv);
    const ctx = ctxDe(c.conv);
    const menor = await semearServicoOrc(a, c.empresa, {
      nome: "Menor",
      precoCentavos: 10_000,
      descontoMaximoPct: 5,
    });
    const maior = await semearServicoOrc(a, c.empresa, {
      nome: "Maior",
      precoCentavos: 10_000,
      descontoMaximoPct: 20,
    });
    const zero = await semearServicoOrc(a, c.empresa, {
      nome: "Zero",
      precoCentavos: 10_000,
      descontoMaximoPct: 0,
    });
    expect(await o.sec.aplicarDesconto(ctx, vez, menor, 6)).toMatchObject({
      ok: true,
      situacao: "esperando_dono",
    });
    expect(await o.sec.aplicarDesconto(ctx, vez, menor, 5)).toMatchObject({
      ok: true,
      situacao: "enviado",
    });
    expect(await o.sec.aplicarDesconto(ctx, vez, maior, 20)).toMatchObject({
      ok: true,
      situacao: "enviado",
      valorCentavos: 8000,
    });
    expect(await o.sec.aplicarDesconto(ctx, vez, zero, 1)).toEqual({
      ok: false,
      motivo: "sem_desconto",
    });
  });

  it("sem desconto na empresa nem no serviço: sem_desconto", async () => {
    const c = await cena({ desconto: 0, limite: null });
    expect(await o.sec.aplicarDesconto(ctxDe(c.conv), await vezDe(s, c.conv), c.corte, 5)).toEqual({
      ok: false,
      motivo: "sem_desconto",
    });
    expect(await contar(a, c.empresa, "orcamentos")).toBe(0);
  });

  it("só serviço de preço fixo tem desconto: 'a partir de' e 'sob orçamento' dão so_preco_fixo", async () => {
    const c = await cena();
    const vez = await vezDe(s, c.conv);
    for (const servico of [c.progressiva, c.mechas]) {
      expect(await o.sec.aplicarDesconto(ctxDe(c.conv), vez, servico, 5)).toEqual({
        ok: false,
        motivo: "so_preco_fixo",
      });
    }
  });

  it("preços desligados na secretária: precos_desligados (a conta nunca é feita)", async () => {
    const c = await cena();
    await definirConfig(a, c.empresa, { informarPrecos: false });
    expect(await o.sec.aplicarDesconto(ctxDe(c.conv), await vezDe(s, c.conv), c.corte, 5)).toEqual({
      ok: false,
      motivo: "precos_desligados",
    });
    expect(await contar(a, c.empresa, "orcamentos")).toBe(0);
  });

  it("serviço inexistente, desativado, de outra empresa ou id torto: servico_nao_encontrado (R2)", async () => {
    const c = await cena();
    const outra = await semearEmpresa(a, { nome: "Outra" });
    const deOutra = await semearServico(a, outra, { nome: "Corte B" });
    const desativado = await semearServicoOrc(a, c.empresa, { nome: "Antigo", ativo: false });
    const vez = await vezDe(s, c.conv);
    for (const id of [randomUUID(), deOutra, desativado, "torto"]) {
      expect(await o.sec.aplicarDesconto(ctxDe(c.conv), vez, id, 5), id).toEqual({
        ok: false,
        motivo: "servico_nao_encontrado",
      });
    }
  });

  it("percentual que não é inteiro de 1 a 100 é dado_invalido (nada de 7,5 nem texto)", async () => {
    const c = await cena();
    const vez = await vezDe(s, c.conv);
    for (const pct of [
      0,
      -5,
      101,
      7.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      "10" as unknown as number,
    ]) {
      expect(await o.sec.aplicarDesconto(ctxDe(c.conv), vez, c.corte, pct), String(pct)).toEqual({
        ok: false,
        motivo: "dado_invalido",
      });
    }
  });

  it("um novo desconto substitui o anterior: o antigo é cancelado pela secretária e só um segue valendo", async () => {
    const c = await cena();
    const vez = await vezDe(s, c.conv);
    const r1 = await o.sec.aplicarDesconto(ctxDe(c.conv), vez, c.corte, 5);
    const r2 = await o.sec.aplicarDesconto(ctxDe(c.conv), vez, c.corte, 10);
    if (!r1.ok || !r2.ok || r1.situacao !== "enviado" || r2.situacao !== "enviado") {
      throw new Error("esperava dois enviados");
    }
    const l1 = await orcamentoDoBanco(a, c.empresa, r1.orcamentoId);
    const l2 = await orcamentoDoBanco(a, c.empresa, r2.orcamentoId);
    expect(l1).toMatchObject({ estado: "cancelado", cancelado_por: ATOR_SECRETARIA });
    expect(l2.estado).toBe("enviado");
    const trilha = await auditoriaDe(a, c.empresa, "orcamentos", r1.orcamentoId);
    expect(trilha[trilha.length - 1]?.ator_id).toBe(ATOR_SECRETARIA);
    // Os valores liberados agora são só os do desconto novo.
    const v = await o.sec.valoresLiberados(ctxDe(c.conv));
    expect(v).toEqual({ valoresCentavos: [4500], percentuais: [10] });
  });

  it("desconto com prazo vencido é marcado vencido (e não cancelado) quando um novo o substitui", async () => {
    const c = await cena();
    const vez = await vezDe(s, c.conv);
    const r1 = await o.sec.aplicarDesconto(ctxDe(c.conv), vez, c.corte, 5);
    if (!r1.ok) {
      throw new Error("esperava ok");
    }
    await vencerPrazo(a, c.empresa, r1.orcamentoId);
    const r2 = await o.sec.aplicarDesconto(ctxDe(c.conv), vez, c.corte, 8);
    expect(r2).toMatchObject({ ok: true, situacao: "enviado" });
    expect((await orcamentoDoBanco(a, c.empresa, r1.orcamentoId)).estado).toBe("vencido");
  });

  it("limite de 3 esperando o dono: o desconto que vai ao dono é recusado; o dentro da regra não depende", async () => {
    const c = await cena();
    const vez = await vezDe(s, c.conv);
    for (let i = 0; i < 3; i += 1) {
      const r = await o.sec.aplicarDesconto(ctxDe(c.conv), vez, c.corte, 50 + i);
      expect(r).toMatchObject({ ok: true, situacao: "esperando_dono" });
    }
    expect(await o.sec.aplicarDesconto(ctxDe(c.conv), vez, c.corte, 60)).toEqual({
      ok: false,
      motivo: "limite_orcamentos",
    });
    expect(await o.sec.aplicarDesconto(ctxDe(c.conv), vez, c.corte, 10)).toMatchObject({
      ok: true,
      situacao: "enviado",
    });
  });

  it("mudar o preço do serviço depois não muda o desconto já enviado (R13)", async () => {
    const c = await cena();
    const r = await o.sec.aplicarDesconto(ctxDe(c.conv), await vezDe(s, c.conv), c.corte, 10);
    if (!r.ok) {
      throw new Error("esperava ok");
    }
    await comoDonoAtor(a.dono, c.empresa, c.conta, (cx) =>
      cx.query("UPDATE public.servicos SET preco_centavos = 9000 WHERE id = $1", [c.corte]),
    );
    const l = await orcamentoDoBanco(a, c.empresa, r.orcamentoId);
    expect(l).toMatchObject({ preco_tabela_centavos: 5000, valor_centavos: 4500 });
  });

  it("vez perdida e conversa calada: lança vez_perdida e nada é gravado", async () => {
    const c = await cena();
    const outra = await abrirConversaOrc(s, c.empresa, { telefone: telefoneTeste(2) });
    await expect(
      o.sec.aplicarDesconto(ctxDe(c.conv), await vezDe(s, outra), c.corte, 5),
    ).rejects.toMatchObject({ codigo: "vez_perdida" });
    const vez = await vezDe(s, c.conv);
    await s.conversas.chamarDono(vez, { motivo: "outro" });
    await expect(o.sec.aplicarDesconto(ctxDe(c.conv), vez, c.corte, 5)).rejects.toMatchObject({
      codigo: "vez_perdida",
    });
    expect(await contar(a, c.empresa, "orcamentos")).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// OA12. responderOrcamento (R5)
// ---------------------------------------------------------------------------------------------

describe("OA12. responderOrcamento", () => {
  it("aceitar com o 'sim' conferido: aceito, com respondido_em e a secretária na auditoria", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, id, c.conta);
    const r = await o.sec.responderOrcamento(
      ctxDe(c.conv),
      await vezDe(s, c.conv),
      id,
      "aceito",
      true,
    );
    expect(r).toEqual({
      ok: true,
      estado: "aceito",
      orcamentoId: id,
      servicoId: c.mechas,
      servicoNome: "Mechas",
    });
    const l = await orcamentoDoBanco(a, c.empresa, id);
    expect(l.estado).toBe("aceito");
    expect(l.respondido_em).toBeInstanceOf(Date);
    const trilha = await auditoriaDe(a, c.empresa, "orcamentos", id);
    expect(trilha[trilha.length - 1]?.ator_id).toBe(ATOR_SECRETARIA);
  });

  it("R5: aceitar sem o 'sim' conferido é recusado e nada muda; recusar não exige", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, id, c.conta);
    const vez = await vezDe(s, c.conv);
    expect(await o.sec.responderOrcamento(ctxDe(c.conv), vez, id, "aceito", false)).toEqual({
      ok: false,
      motivo: "sem_confirmacao_do_cliente",
    });
    expect((await orcamentoDoBanco(a, c.empresa, id)).estado).toBe("enviado");
    const r = await o.sec.responderOrcamento(ctxDe(c.conv), vez, id, "recusado", false);
    expect(r).toMatchObject({ ok: true, estado: "recusado" });
  });

  it("aceitar um orçamento não marca horário: nenhum agendamento nasce (R5)", async () => {
    const c = await cena();
    await aceitarMechas(c);
    expect(await agendamentosDe(a, c.empresa)).toHaveLength(0);
    expect(await propostasDe(a, c.empresa)).toHaveLength(0);
  });

  it("não encontrado: esperando o dono, cancelado, de outro telefone, de outra empresa, inexistente ou id torto", async () => {
    const c = await cena();
    const vez = await vezDe(s, c.conv);
    const esperando = await pedirMechas(c);
    const cancelado = await semearPedido(a, c.empresa, c.conv);
    await comoDonoAtor(a.dono, c.empresa, c.conta, (cx) =>
      cx.query(
        "UPDATE public.orcamentos SET estado = 'cancelado', cancelado_por = $2 WHERE id = $1",
        [cancelado, c.conta],
      ),
    );
    const outroTel = await abrirConversaOrc(s, c.empresa, { telefone: telefoneTeste(2) });
    const doOutro = await semearPedido(a, c.empresa, outroTel);
    await aprovarComoDono(a, c.empresa, doOutro, c.conta);
    const outra = await semearEmpresa(a, { nome: "Outra" });
    const convB = await abrirConversaOrc(s, outra);
    const deOutra = await semearPedido(a, outra, convB);
    await aprovarComoDono(a, outra, deOutra, await contaDeDono(a, outra));
    for (const id of [esperando, cancelado, doOutro, deOutra, randomUUID(), "torto"]) {
      expect(await o.sec.responderOrcamento(ctxDe(c.conv), vez, id, "aceito", true), id).toEqual({
        ok: false,
        motivo: "nao_encontrado",
      });
    }
    expect((await orcamentoDoBanco(a, c.empresa, doOutro)).estado).toBe("enviado");
  });

  it("já respondido: responder de novo (aceito ou recusado) é ja_respondido", async () => {
    const c = await cena();
    const id = await aceitarMechas(c);
    const vez = await vezDe(s, c.conv);
    expect(await o.sec.responderOrcamento(ctxDe(c.conv), vez, id, "recusado", true)).toEqual({
      ok: false,
      motivo: "ja_respondido",
    });
    expect(await o.sec.responderOrcamento(ctxDe(c.conv), vez, id, "aceito", true)).toEqual({
      ok: false,
      motivo: "ja_respondido",
    });
  });

  it("vencido: o código recusa (vencido) e o banco também recusa o aceite direto (23514)", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, id, c.conta);
    await vencerPrazo(a, c.empresa, id);
    const vez = await vezDe(s, c.conv);
    expect(await o.sec.responderOrcamento(ctxDe(c.conv), vez, id, "aceito", true)).toEqual({
      ok: false,
      motivo: "vencido",
    });
    expect(await o.sec.responderOrcamento(ctxDe(c.conv), vez, id, "recusado", false)).toEqual({
      ok: false,
      motivo: "vencido",
    });
    // O banco, sozinho, também não deixa aceitar depois do prazo.
    const e = await comoDonoAtor(a.dono, c.empresa, ATOR_SECRETARIA, (cx) =>
      cx.query("UPDATE public.orcamentos SET estado = 'aceito' WHERE id = $1", [id]),
    ).catch((x: { code?: string; message?: string }) => x);
    expect((e as { code?: string }).code).toBe("23514");
    expect((e as { message?: string }).message).toContain("orcamento_vencido");
  });

  it("resposta fora de 'aceito' e 'recusado' é dado_invalido", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, id, c.conta);
    for (const resposta of ["talvez", "cancelado", "vencido", ""]) {
      expect(
        await o.sec.responderOrcamento(
          ctxDe(c.conv),
          await vezDe(s, c.conv),
          id,
          resposta as "aceito",
          true,
        ),
      ).toEqual({ ok: false, motivo: "dado_invalido" });
    }
    expect((await orcamentoDoBanco(a, c.empresa, id)).estado).toBe("enviado");
  });

  it("vez de outra conversa: vez_perdida", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, id, c.conta);
    const outra = await abrirConversaOrc(s, c.empresa, { telefone: telefoneTeste(2) });
    await expect(
      o.sec.responderOrcamento(ctxDe(c.conv), await vezDe(s, outra), id, "aceito", true),
    ).rejects.toMatchObject({ codigo: "vez_perdida" });
  });
});

// ---------------------------------------------------------------------------------------------
// OA13. valoresLiberados (R4)
// ---------------------------------------------------------------------------------------------

describe("OA13. valoresLiberados", () => {
  it("começa vazio e não libera nada de quem espera o dono", async () => {
    const c = await cena();
    expect(await o.sec.valoresLiberados(ctxDe(c.conv))).toEqual({
      valoresCentavos: [],
      percentuais: [],
    });
    await pedirMechas(c);
    expect(await o.sec.valoresLiberados(ctxDe(c.conv))).toEqual({
      valoresCentavos: [],
      percentuais: [],
    });
  });

  it("libera o valor aprovado pelo dono, mas não o percentual (só o da regra vira percentual)", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, id, c.conta, { valor: 35_000 });
    expect(await o.sec.valoresLiberados(ctxDe(c.conv))).toEqual({
      valoresCentavos: [35_000],
      percentuais: [],
    });
  });

  it("desconto pela regra libera valor e percentual", async () => {
    const c = await cena();
    await o.sec.aplicarDesconto(ctxDe(c.conv), await vezDe(s, c.conv), c.corte, 10);
    expect(await o.sec.valoresLiberados(ctxDe(c.conv))).toEqual({
      valoresCentavos: [4500],
      percentuais: [10],
    });
  });

  it("depois do prazo, cancelado, recusado ou vencido não libera; aceito continua liberado", async () => {
    const c = await cena();
    const aberto = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, aberto, c.conta, { valor: 11_100 });
    await vencerPrazo(a, c.empresa, aberto);
    expect((await o.sec.valoresLiberados(ctxDe(c.conv))).valoresCentavos).toEqual([]);
    const outro = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, outro, c.conta, { valor: 22_200 });
    await o.sec.responderOrcamento(ctxDe(c.conv), await vezDe(s, c.conv), outro, "recusado", false);
    expect((await o.sec.valoresLiberados(ctxDe(c.conv))).valoresCentavos).toEqual([]);
    const aceito = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, aceito, c.conta, { valor: 33_300 });
    await o.sec.responderOrcamento(ctxDe(c.conv), await vezDe(s, c.conv), aceito, "aceito", true);
    expect((await o.sec.valoresLiberados(ctxDe(c.conv))).valoresCentavos).toEqual([33_300]);
    await comoDonoAtor(a.dono, c.empresa, c.conta, (cx) =>
      cx.query(
        "UPDATE public.orcamentos SET estado = 'cancelado', cancelado_por = $2 WHERE id = $1",
        [aceito, c.conta],
      ),
    );
    expect((await o.sec.valoresLiberados(ctxDe(c.conv))).valoresCentavos).toEqual([]);
  });

  it("R4: o valor de outro cliente nunca aparece, nem com contexto forjado", async () => {
    const c = await cena();
    const outra = await abrirConversaOrc(s, c.empresa, { telefone: telefoneTeste(2) });
    const id = await semearPedido(a, c.empresa, outra);
    await aprovarComoDono(a, c.empresa, id, c.conta, { valor: 77_700 });
    expect(await o.sec.valoresLiberados(ctxDe(c.conv))).toEqual({
      valoresCentavos: [],
      percentuais: [],
    });
    // Contexto com o índice do outro cliente e a conversa de quem pergunta: o banco confere e recusa.
    const forjado = { ...ctxDe(c.conv), telefoneIndice: outra.telefoneIndice };
    expect(await o.sec.valoresLiberados(forjado)).toEqual({ valoresCentavos: [], percentuais: [] });
    // Contexto com a conversa do outro cliente e o índice de quem pergunta: idem.
    const forjado2 = { ...ctxDe(outra), telefoneIndice: c.conv.telefoneIndice };
    expect(await o.sec.valoresLiberados(forjado2)).toEqual({
      valoresCentavos: [],
      percentuais: [],
    });
    // E o dono de verdade desse valor o vê.
    expect((await o.sec.valoresLiberados(ctxDe(outra))).valoresCentavos).toEqual([77_700]);
  });

  it("R2: o valor de outra empresa nunca aparece (mesmo telefone, outra empresa)", async () => {
    const c = await cena();
    const outra = await semearEmpresa(a, { nome: "Outra" });
    const convB = await abrirConversaOrc(s, outra);
    const contaB = await contaDeDono(a, outra);
    const idB = await semearPedido(a, outra, convB);
    await aprovarComoDono(a, outra, idB, contaB, { valor: 55_500 });
    expect(await o.sec.valoresLiberados(ctxDe(c.conv))).toEqual({
      valoresCentavos: [],
      percentuais: [],
    });
    expect(await o.sec.valoresLiberados({ ...ctxDe(c.conv), empresaId: outra })).toEqual({
      valoresCentavos: [],
      percentuais: [],
    });
  });

  it("conversa calada ou fora da janela: nada liberado", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, id, c.conta, { valor: 35_000 });
    await s.conversas.chamarDono(await vezDe(s, c.conv), { motivo: "outro" });
    expect(await o.sec.valoresLiberados(ctxDe(c.conv))).toEqual({
      valoresCentavos: [],
      percentuais: [],
    });
  });
});

// ---------------------------------------------------------------------------------------------
// OA14. novidadesParaOModelo
// ---------------------------------------------------------------------------------------------

describe("OA14. novidadesParaOModelo", () => {
  it("conversa nova (desde = null): traz esperando, enviado válido e aceito", async () => {
    const c = await cena();
    const esperando = await pedirMechas(c);
    const enviado = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, enviado, c.conta, { valor: 20_000 });
    const aceito = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, aceito, c.conta, { valor: 30_000 });
    await o.sec.responderOrcamento(ctxDe(c.conv), await vezDe(s, c.conv), aceito, "aceito", true);
    const lista = await o.sec.novidadesParaOModelo(ctxDe(c.conv), null);
    const por = Object.fromEntries(lista.map((n) => [n.orcamentoId, n]));
    expect(por[esperando]).toMatchObject({
      situacao: "esperando_o_responsavel",
      valorCentavos: null,
      servico: "Mechas",
    });
    expect(por[enviado]).toMatchObject({
      situacao: "enviado",
      valorCentavos: 20_000,
      entregue: false,
    });
    expect(por[enviado]?.validoAteRotulo).toMatch(/^\d{2}\/\d{2}$/);
    expect(por[aceito]).toMatchObject({ situacao: "aceito", valorCentavos: 30_000 });
  });

  it("não traz o que já venceu nem o cancelado em conversa nova", async () => {
    const c = await cena();
    const v = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, v, c.conta);
    await vencerPrazo(a, c.empresa, v);
    const k = await pedirMechas(c);
    await comoDonoAtor(a.dono, c.empresa, c.conta, (cx) =>
      cx.query(
        "UPDATE public.orcamentos SET estado = 'cancelado', cancelado_por = $2 WHERE id = $1",
        [k, c.conta],
      ),
    );
    expect(await o.sec.novidadesParaOModelo(ctxDe(c.conv), null)).toEqual([]);
  });

  it("desde uma data: traz o que o dono aprovou, não orçou ou cancelou depois dela", async () => {
    const c = await cena();
    const aprovado = await pedirMechas(c);
    const naoOrcado = await pedirMechas(c);
    const antes = new Date();
    await new Promise((r) => setTimeout(r, 30));
    await aprovarComoDono(a, c.empresa, aprovado, c.conta, {
      valor: 44_000,
      entregueEm: c.conv.id,
    });
    await comoDonoAtor(a.dono, c.empresa, c.conta, (cx) =>
      cx.query(
        "UPDATE public.orcamentos SET estado = 'cancelado', cancelado_por = $2 WHERE id = $1",
        [naoOrcado, c.conta],
      ),
    );
    const lista = await o.sec.novidadesParaOModelo(ctxDe(c.conv), antes);
    const por = Object.fromEntries(lista.map((n) => [n.orcamentoId, n]));
    expect(por[aprovado]).toMatchObject({
      situacao: "enviado",
      valorCentavos: 44_000,
      entregue: true,
    });
    expect(por[naoOrcado]).toMatchObject({ situacao: "nao_orcado", valorCentavos: null });
    // Mais tarde que tudo isso: nada de novo.
    expect(await o.sec.novidadesParaOModelo(ctxDe(c.conv), new Date(Date.now() + 1000))).toEqual(
      [],
    );
  });

  it("enviado depois cancelado pelo dono: 'cancelado' (tinha valor); o desconto trocado pela secretária não é novidade", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, id, c.conta);
    const antes = new Date();
    await new Promise((r) => setTimeout(r, 30));
    await comoDonoAtor(a.dono, c.empresa, c.conta, (cx) =>
      cx.query(
        "UPDATE public.orcamentos SET estado = 'cancelado', cancelado_por = $2 WHERE id = $1",
        [id, c.conta],
      ),
    );
    const vez = await vezDe(s, c.conv);
    await o.sec.aplicarDesconto(ctxDe(c.conv), vez, c.corte, 5);
    await o.sec.aplicarDesconto(ctxDe(c.conv), vez, c.corte, 6);
    const lista = await o.sec.novidadesParaOModelo(ctxDe(c.conv), antes);
    expect(lista.map((n) => n.situacao)).toEqual(["cancelado"]);
    expect(lista[0]?.valorCentavos).toBeNull();
  });

  it("com `desde`: orçamento aprovado e depois vencido, ou recusado, não aparece nem com valor", async () => {
    const c = await cena();
    const antes = new Date(Date.now() - 3_600_000);
    const vigente = await pedirMechas(c);
    const vencido = await pedirMechas(c);
    const recusado = await pedirMechas(c);
    for (const id of [vigente, vencido, recusado]) {
      await aprovarComoDono(a, c.empresa, id, c.conta, { valor: 21_000 });
    }
    // Só o prazo passa (enviado_em continua depois de `antes`): o orçamento ainda casa com o filtro.
    await comoDonoAtor(a.dono, c.empresa, ATOR_SECRETARIA, async (cx) => {
      await cx.query("ALTER TABLE public.orcamentos DISABLE TRIGGER orcamentos_1_transicao");
      await cx.query(
        `UPDATE public.orcamentos
            SET enviado_em = clock_timestamp() - interval '2 minutes',
                valido_ate = clock_timestamp() - interval '1 minute'
          WHERE id = $1`,
        [vencido],
      );
      await cx.query("ALTER TABLE public.orcamentos ENABLE TRIGGER orcamentos_1_transicao");
    });
    await o.sec.responderOrcamento(
      ctxDe(c.conv),
      await vezDe(s, c.conv),
      recusado,
      "recusado",
      false,
    );
    const lista = await o.sec.novidadesParaOModelo(ctxDe(c.conv), antes);
    expect(lista.map((n) => n.orcamentoId)).toEqual([vigente]);
    expect(lista[0]).toMatchObject({ situacao: "enviado", valorCentavos: 21_000 });
    expect(JSON.stringify(lista)).not.toContain(vencido);
    expect(JSON.stringify(lista)).not.toContain(recusado);
  });

  it("não traz texto do pedido, respostas nem telefone: só o que a secretária precisa", async () => {
    const c = await cena();
    await pedirMechas(c);
    const lista = await o.sec.novidadesParaOModelo(ctxDe(c.conv), null);
    const texto = JSON.stringify(lista);
    expect(texto).not.toContain("californianas");
    expect(texto).not.toContain("Loiro mel");
    expect(Object.keys(lista[0] ?? {}).sort()).toEqual(
      ["entregue", "orcamentoId", "servico", "situacao", "validoAteRotulo", "valorCentavos"].sort(),
    );
  });

  it("outro cliente e outra empresa não aparecem", async () => {
    const c = await cena();
    const outra = await abrirConversaOrc(s, c.empresa, { telefone: telefoneTeste(2) });
    await semearPedido(a, c.empresa, outra);
    expect(await o.sec.novidadesParaOModelo(ctxDe(c.conv), null)).toEqual([]);
    expect(await o.sec.novidadesParaOModelo(ctxDe(outra), null)).toHaveLength(1);
  });
});

describe("OA14b. orcamentosDoCliente", () => {
  it("lista os do cliente, do mais novo ao mais antigo, com o estado de verdade e valor só quando enviado ou aceito", async () => {
    const c = await cena();
    const esperando = await pedirMechas(c);
    const vencendo = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, vencendo, c.conta, { valor: 10_000 });
    await vencerPrazo(a, c.empresa, vencendo);
    const valendo = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, valendo, c.conta, { valor: 20_000 });
    const lista = await o.sec.orcamentosDoCliente(ctxDe(c.conv));
    expect(lista.map((x) => [x.id, x.estado, x.valorCentavos])).toEqual([
      [valendo, "enviado", 20_000],
      [vencendo, "vencido", null],
      [esperando, "esperando_dono", null],
    ]);
    expect(lista[0]?.validoAteRotulo).toMatch(/^\d{2}\/\d{2}$/);
    expect(lista[1]?.validoAteRotulo).toBeNull();
  });

  it("não mostra orçamento de outro telefone, e o contexto forjado devolve lista vazia", async () => {
    const c = await cena();
    const outra = await abrirConversaOrc(s, c.empresa, { telefone: telefoneTeste(2) });
    await semearPedido(a, c.empresa, outra);
    expect(await o.sec.orcamentosDoCliente(ctxDe(c.conv))).toEqual([]);
    expect(
      await o.sec.orcamentosDoCliente({ ...ctxDe(c.conv), telefoneIndice: outra.telefoneIndice }),
    ).toEqual([]);
  });
});

describe("OA14c. regrasDePreco e orcamentosLigados", () => {
  it("regrasDePreco nunca mostra o número interno de 'sob orçamento'; mostra o desconto só quando maior que 0", async () => {
    const c = await cena();
    const regras = await o.sec.regrasDePreco(ctxDe(c.conv));
    const por = Object.fromEntries(regras.map((r) => [r.nome, r]));
    expect(por.Corte).toMatchObject({
      tipoPreco: "fixo",
      precoCentavos: 5000,
      descontoMaximoPct: 10,
      perguntas: [],
    });
    expect(por.Progressiva).toMatchObject({
      tipoPreco: "a_partir_de",
      precoCentavos: 18_000,
      perguntas: ["Qual o comprimento do cabelo?"],
    });
    expect(por.Mechas).toMatchObject({ tipoPreco: "sob_orcamento", precoCentavos: null });
    expect(JSON.stringify(regras)).not.toContain("123400");
    await definirRegras(a, c.empresa, { desconto: 0 });
    const semDesconto = await o.sec.regrasDePreco(ctxDe(c.conv));
    expect(semDesconto.every((r) => r.descontoMaximoPct === null)).toBe(true);
  });

  it("regrasDePreco não lista serviço desativado nem de outra empresa", async () => {
    const c = await cena();
    await semearServicoOrc(a, c.empresa, { nome: "Antigo", ativo: false });
    const outra = await semearEmpresa(a, { nome: "Outra" });
    await semearServico(a, outra, { nome: "Escova B" });
    const nomes = (await o.sec.regrasDePreco(ctxDe(c.conv))).map((r) => r.nome);
    expect(nomes).not.toContain("Antigo");
    expect(nomes).not.toContain("Escova B");
  });

  it("orcamentosLigados: sim com serviço não fixo ou desconto; não com tudo fixo e sem desconto; empresa inexistente não", async () => {
    const c = await cena();
    expect(await o.sec.orcamentosLigados(c.empresa)).toBe(true);
    const simples = await semearEmpresa(a, { nome: "Simples" });
    await semearServico(a, simples, { nome: "Corte S" });
    expect(await o.sec.orcamentosLigados(simples)).toBe(false);
    await definirRegras(a, simples, { desconto: 5 });
    expect(await o.sec.orcamentosLigados(simples)).toBe(true);
    await definirRegras(a, simples, { desconto: 0 });
    expect(await o.sec.orcamentosLigados(simples)).toBe(false);
    await semearServicoOrc(a, simples, { nome: "Sob", tipoPreco: "sob_orcamento" });
    expect(await o.sec.orcamentosLigados(simples)).toBe(true);
    expect(await o.sec.orcamentosLigados(randomUUID() as never)).toBe(false);
    expect(await o.sec.orcamentosLigados("torto" as never)).toBe(false);
  });

  it("serviço desativado não liga os orçamentos", async () => {
    const simples = await semearEmpresa(a, { nome: "Simples" });
    await semearServico(a, simples, { nome: "Corte S" });
    await semearServicoOrc(a, simples, { nome: "Sob", tipoPreco: "sob_orcamento", ativo: false });
    expect(await o.sec.orcamentosLigados(simples)).toBe(false);
  });

  it("a conversa guarda a decisão da abertura (congelada): ligar depois não muda a conversa que já existe", async () => {
    const c = await cena();
    const sem = await abrirConversaOrc(s, c.empresa, {
      telefone: telefoneTeste(5),
      ligados: false,
    });
    expect(sem.orcamentosLigados).toBe(false);
    expect(c.conv.orcamentosLigados).toBe(true);
    const de_novo = await abrirConversaOrc(s, c.empresa, {
      telefone: telefoneTeste(5),
      ligados: true,
    });
    expect(de_novo.id).toBe(sem.id);
    expect(de_novo.orcamentosLigados).toBe(false);
    const padrao = await s.conversas.abrirOuAcharConversa({
      empresaId: c.empresa,
      canal: "simulador",
      telefone: telefoneTeste(6),
      modeloInicial: "claude-haiku-5-5",
      contextoEmpresa: "x",
      versaoPrompt: "v",
    });
    expect(padrao.ok && padrao.conversa.orcamentosLigados).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// OA15. proposta de marcação com orçamento aceito (R5, R13)
// ---------------------------------------------------------------------------------------------

describe("OA15. proposta de marcação com orçamento", () => {
  const dia = () => diaDeHoje(3);
  const opcoes = (c: CenaOrc, servico: string) => ({
    servico,
    profissional: servico === c.corte ? c.profissional : c.profissionalOrc,
  });

  it("o valor do orçamento aceito vai para a proposta, com o vínculo, e aparece no resumo", async () => {
    const c = await cena();
    const orc = await aceitarMechas(c, 35_000);
    const { propostaId, resumo } = await proporOk(
      s,
      c,
      c.conv,
      dia(),
      "10:00",
      opcoes(c, c.mechas),
    );
    expect(resumo).toContain("R$ 350,00");
    const p = (await propostasDe(a, c.empresa)).find((x) => x.id === propostaId);
    expect(p?.preco_centavos).toBe(35_000);
    const v = await lerComoDono<{ orcamento_id: string }>(
      a,
      c.empresa,
      "SELECT orcamento_id FROM public.propostas_agendamento WHERE id = $1",
      [propostaId],
    );
    expect(v[0]?.orcamento_id).toBe(orc);
  });

  it("com preços desligados, o valor do orçamento ainda aparece (o dono o deu a este cliente)", async () => {
    const c = await cena();
    await aceitarMechas(c, 35_000);
    await definirConfig(a, c.empresa, { informarPrecos: false });
    const { resumo } = await proporOk(s, c, c.conv, dia(), "10:00", opcoes(c, c.mechas));
    expect(resumo).toContain("R$ 350,00");
  });

  it("confirmada, a marcação nasce com o valor do orçamento (R13) e o orçamento serve uma vez só", async () => {
    const c = await cena();
    await aceitarMechas(c, 35_000);
    const { propostaId } = await proporOk(s, c, c.conv, dia(), "10:00", opcoes(c, c.mechas));
    const r = await confirmar(s, c.conv, propostaId);
    expect(r.ok).toBe(true);
    const ags = await agendamentosDe(a, c.empresa);
    expect(ags).toHaveLength(1);
    expect(ags[0]?.preco_centavos).toBe(35_000);
    // Segunda marcação do mesmo serviço: o orçamento já foi usado; vale o preço de referência do
    // serviço, sem número no resumo (sob orçamento).
    const segunda = await proporOk(s, c, c.conv, diaDeHoje(4), "10:00", opcoes(c, c.mechas));
    expect(segunda.resumo).toContain("valor sob orçamento");
    expect(segunda.resumo).not.toContain("350,00");
    expect(segunda.resumo).not.toContain("1.234,00");
    const v = await lerComoDono<{ orcamento_id: string | null }>(
      a,
      c.empresa,
      "SELECT orcamento_id FROM public.propostas_agendamento WHERE id = $1",
      [segunda.propostaId],
    );
    expect(v[0]?.orcamento_id).toBeNull();
  });

  it("o orçamento de um telefone nunca vale para outro (R4)", async () => {
    const c = await cena();
    await aceitarMechas(c, 35_000);
    const outra = await abrirConversaOrc(s, c.empresa, { telefone: telefoneTeste(2) });
    const { resumo } = await proporOk(s, c, outra, dia(), "10:00", opcoes(c, c.mechas));
    expect(resumo).not.toContain("350,00");
    expect(resumo).toContain("valor sob orçamento");
  });

  it("só orçamento ACEITO vale: enviado, recusado e esperando não entram; o de outro serviço também não", async () => {
    const c = await cena();
    const enviado = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, enviado, c.conta, { valor: 35_000 });
    let r = await proporOk(s, c, c.conv, dia(), "10:00", opcoes(c, c.mechas));
    expect(r.resumo).not.toContain("350,00");
    await o.sec.responderOrcamento(
      ctxDe(c.conv),
      await vezDe(s, c.conv),
      enviado,
      "recusado",
      false,
    );
    r = await proporOk(s, c, c.conv, dia(), "11:00", opcoes(c, c.mechas));
    expect(r.resumo).not.toContain("350,00");
    // Orçamento aceito de Mechas não muda o preço do Corte.
    await aceitarMechas(c, 40_000);
    r = await proporOk(s, c, c.conv, dia(), "14:00", opcoes(c, c.corte));
    expect(r.resumo).toContain("R$ 50,00");
    expect(r.resumo).not.toContain("400,00");
  });

  it("serviço de preço fixo sem orçamento: preço de tabela, sem mudança de comportamento", async () => {
    const c = await cena();
    const { propostaId, resumo } = await proporOk(s, c, c.conv, dia(), "10:00", opcoes(c, c.corte));
    expect(resumo).toContain("R$ 50,00");
    const p = (await propostasDe(a, c.empresa)).find((x) => x.id === propostaId);
    expect(p?.preco_centavos).toBe(5000);
    await definirConfig(a, c.empresa, { informarPrecos: false });
    const sem = await proporOk(s, c, c.conv, dia(), "11:00", opcoes(c, c.corte));
    expect(sem.resumo).not.toContain("R$");
  });

  it("desconto aceito vira o preço da marcação do serviço fixo", async () => {
    const c = await cena();
    const d = await o.sec.aplicarDesconto(ctxDe(c.conv), await vezDe(s, c.conv), c.corte, 10);
    if (!d.ok) {
      throw new Error("desconto recusado");
    }
    await o.sec.responderOrcamento(
      ctxDe(c.conv),
      await vezDe(s, c.conv),
      d.orcamentoId,
      "aceito",
      true,
    );
    const { propostaId, resumo } = await proporOk(s, c, c.conv, dia(), "10:00", opcoes(c, c.corte));
    expect(resumo).toContain("R$ 45,00");
    expect((await confirmar(s, c.conv, propostaId)).ok).toBe(true);
    expect((await agendamentosDe(a, c.empresa))[0]?.preco_centavos).toBe(4500);
  });

  it("'a partir de' sem orçamento diz o mínimo; sem informar preços, não diz número", async () => {
    const c = await cena();
    const r = await proporOk(s, c, c.conv, dia(), "10:00", opcoes(c, c.progressiva));
    expect(r.resumo).toContain("a partir de R$ 180,00");
    await definirConfig(a, c.empresa, { informarPrecos: false });
    const sem = await proporOk(s, c, c.conv, dia(), "11:00", opcoes(c, c.progressiva));
    expect(sem.resumo).not.toContain("180,00");
  });

  it("havendo dois aceitos do mesmo serviço, vale o mais recente", async () => {
    const c = await cena();
    await aceitarMechas(c, 30_000);
    await new Promise((r) => setTimeout(r, 30));
    await aceitarMechas(c, 31_000);
    const { resumo } = await proporOk(s, c, c.conv, dia(), "10:00", opcoes(c, c.mechas));
    expect(resumo).toContain("R$ 310,00");
  });

  it("o vínculo da proposta não muda depois de criada (propostas são imutáveis) e um orçamento serve a uma confirmada só", async () => {
    const c = await cena();
    const orc = await aceitarMechas(c, 35_000);
    const { propostaId } = await proporOk(s, c, c.conv, dia(), "10:00", opcoes(c, c.mechas));
    const e = await comoDonoAtor(a.dono, c.empresa, ATOR_SECRETARIA, (cx) =>
      cx.query("UPDATE public.propostas_agendamento SET orcamento_id = NULL WHERE id = $1", [
        propostaId,
      ]),
    ).catch((x: { code?: string }) => x);
    expect((e as { code?: string }).code).toBeDefined();
    // Confirmada, o índice único impede uma segunda confirmada com o mesmo orçamento.
    expect((await confirmar(s, c.conv, propostaId)).ok).toBe(true);
    const confirmadas = await lerComoDono<{ n: number }>(
      a,
      c.empresa,
      "SELECT count(*)::int AS n FROM public.propostas_agendamento WHERE orcamento_id = $1 AND estado = 'confirmada'",
      [orc],
    );
    expect(confirmadas[0]?.n).toBe(1);
  });

  it("orçamento aceito cancelado pelo dono entre a proposta e o 'sim': a confirmação é recusada e nada é agendado", async () => {
    const c = await cena();
    const orc = await aceitarMechas(c, 35_000);
    const { propostaId } = await proporOk(s, c, c.conv, dia(), "10:00", opcoes(c, c.mechas));
    expect((await o.painel.cancelarOrcamento(c.empresa, orc, c.conta, "Erro no valor")).ok).toBe(
      true,
    );
    const r = await confirmar(s, c.conv, propostaId);
    expect(r).toEqual({ ok: false, motivo: "indisponivel" });
    expect(await agendamentosDe(a, c.empresa)).toHaveLength(0);
    expect((await propostasDe(a, c.empresa)).find((x) => x.id === propostaId)?.estado).toBe(
      "indisponivel",
    );
    const estado = await lerComoDono<{ estado: string }>(
      a,
      c.empresa,
      "SELECT estado FROM public.orcamentos WHERE id = $1",
      [orc],
    );
    expect(estado[0]?.estado).toBe("cancelado");
  });

  it("orçamento já usado por outra confirmação: o índice único vira 'orcamento_usado', sem agendamento a mais", async () => {
    const c = await cena();
    const orc = await aceitarMechas(c, 35_000);
    const um = await proporOk(s, c, c.conv, dia(), "10:00", opcoes(c, c.mechas));
    expect((await confirmar(s, c.conv, um.propostaId)).ok).toBe(true);
    // Uma segunda proposta aberta com o mesmo orçamento (a corrida que o código normal não
    // cria: ele só liga orçamento ainda não usado), inserida direto como a secretária.
    const copia = await comoDonoAtor(a.dono, c.empresa, ATOR_SECRETARIA, (cx) =>
      cx.query<{ id: string }>(
        `INSERT INTO public.propostas_agendamento
           (empresa_id, conversa_id, tipo, seq_mensagem_cliente, orcamento_id, inicio,
            duracao_min, preco_centavos, servico_id, profissional_id, cliente_nome)
         SELECT empresa_id, conversa_id, tipo, seq_mensagem_cliente + 1, orcamento_id,
                inicio + interval '1 day', duracao_min, preco_centavos, servico_id,
                profissional_id, cliente_nome
           FROM public.propostas_agendamento WHERE id = $1
         RETURNING id`,
        [um.propostaId],
      ),
    );
    const segundaId = copia.rows[0]?.id as string;
    const r = await confirmar(s, c.conv, segundaId);
    expect(r).toEqual({ ok: false, motivo: "orcamento_usado" });
    expect(await agendamentosDe(a, c.empresa)).toHaveLength(1);
    const confirmadas = await lerComoDono<{ n: number }>(
      a,
      c.empresa,
      "SELECT count(*)::int AS n FROM public.propostas_agendamento WHERE orcamento_id = $1 AND estado = 'confirmada'",
      [orc],
    );
    expect(confirmadas[0]?.n).toBe(1);
  });

  it("proposta de remarcar ou cancelar nunca leva orçamento (CHECK propostas_orcamento_so_marcar)", async () => {
    const c = await cena();
    const orc = await aceitarMechas(c, 35_000);
    const { propostaId } = await proporOk(s, c, c.conv, dia(), "10:00", opcoes(c, c.mechas));
    const e = await comoDonoAtor(a.dono, c.empresa, ATOR_SECRETARIA, (cx) =>
      cx.query(
        `INSERT INTO public.propostas_agendamento
           (empresa_id, conversa_id, tipo, agendamento_alvo_id, seq_mensagem_cliente, orcamento_id,
            inicio, duracao_min, preco_centavos, servico_id, profissional_id)
         SELECT empresa_id, conversa_id, 'cancelar', NULL, seq_mensagem_cliente + 1, $2,
                NULL, NULL, NULL, NULL, NULL FROM public.propostas_agendamento WHERE id = $1`,
        [propostaId, orc],
      ),
    ).catch((x: { code?: string }) => x);
    expect((e as { code?: string }).code).toBeDefined();
  });
});

// ---------------------------------------------------------------------------------------------
// OA16. contextos forjados: a agenda e os orçamentos respondem igual
// ---------------------------------------------------------------------------------------------

describe("OA16. as mesmas conferências de conversa nos dois módulos", () => {
  it("contexto forjado (telefone, conversa ou empresa trocados): ambos recusam; o válido, ambos aceitam", async () => {
    const c = await cena();
    const outra = await abrirConversaOrc(s, c.empresa, { telefone: telefoneTeste(2) });
    const outraEmpresa = await semearEmpresa(a, { nome: "Outra" });
    const vez = await vezDe(s, c.conv);
    const base = ctxDe(c.conv);
    const variantes: Array<[string, typeof base, boolean]> = [
      ["válido", base, true],
      ["telefone de outro", { ...base, telefoneIndice: outra.telefoneIndice }, false],
      ["telefone zerado", { ...base, telefoneIndice: Buffer.alloc(32) }, false],
      ["conversa de outro", { ...base, conversaId: outra.id }, false],
      ["conversa que não existe", { ...base, conversaId: randomUUID() }, false],
      ["outra empresa", { ...base, empresaId: outraEmpresa }, false],
    ];
    for (const [nome, ctx, valido] of variantes) {
      const viaAgenda = await s.agenda
        .proporMarcacao(
          ctx,
          { ...vez, empresaId: ctx.empresaId, conversaId: ctx.conversaId },
          {
            servicoId: c.corte,
            profissionalId: c.profissional,
            inicio: new Date(Date.now() + 5 * 86_400_000 + 3_600_000 * (valido ? 0 : 1)),
            nomeCliente: "Maria",
          },
          1,
        )
        .then((r) => r.ok)
        .catch(() => false);
      const viaOrc = await o.sec
        .pedirOrcamento(
          ctx,
          { ...vez, empresaId: ctx.empresaId, conversaId: ctx.conversaId },
          { descricao: "x", respostas: [] },
        )
        .then((r) => r.ok)
        .catch(() => false);
      // O horário sorteado pode cair fora do expediente; o que se compara é a regra da conversa.
      if (valido) {
        expect(viaOrc, nome).toBe(true);
      } else {
        expect(viaAgenda, `agenda: ${nome}`).toBe(false);
        expect(viaOrc, `orçamentos: ${nome}`).toBe(false);
      }
    }
  });

  it("janela fechada e conversa calada: os dois módulos recusam", async () => {
    const c = await cena();
    const calada = await abrirConversaOrc(s, c.empresa, { telefone: telefoneTeste(3) });
    await s.conversas.chamarDono(await vezDe(s, calada), { motivo: "outro" });
    const velha = await abrirConversaOrc(s, c.empresa, { telefone: telefoneTeste(4) });
    const vezVelha = await vezDe(s, velha);
    await deslocarJanela(a, c.empresa, velha.id, 30);
    for (const conv of [calada, velha]) {
      const vez = conv === velha ? vezVelha : await vezDe(s, conv);
      const viaAgenda = await propor(s, c, conv, diaDeHoje(3), "10:00")
        .then((r) => r.ok)
        .catch(() => false);
      const viaOrc = await o.sec
        .pedirOrcamento(ctxDe(conv), vez, { descricao: "x", respostas: [] })
        .then((r) => r.ok)
        .catch(() => false);
      expect(viaAgenda).toBe(false);
      expect(viaOrc).toBe(false);
    }
  });
});

describe("OA10b. fotos: gravarMensagemComFoto e fotosDasMensagens", () => {
  it("grava a mensagem e a foto juntas, com seq contínuo, e conta as fotos por mensagem", async () => {
    const c = await cena();
    const r = await o.sec.gravarMensagemComFoto(c.empresa, c.conv.id, "Segue a foto", {
      bytes: pngDe(),
    });
    expect(r).toMatchObject({ ok: true, seq: 1, tipoMime: "image/png" });
    const r2 = await o.sec.gravarMensagemComFoto(c.empresa, c.conv.id, "Outra", {
      bytes: pngDe(70),
    });
    expect(r2).toMatchObject({ ok: true, seq: 2 });
    const msgs = await mensagensDe(a, c.empresa, c.conv.id);
    expect(msgs.map((m) => [m.seq, m.autor, m.texto])).toEqual([
      [1, "cliente", "Segue a foto"],
      [2, "cliente", "Outra"],
    ]);
    expect(await o.sec.fotosDasMensagens(ctxDe(c.conv), [1, 2, 3])).toEqual([
      { seq: 1, quantidade: 1 },
      { seq: 2, quantidade: 1 },
    ]);
  });

  it("recusa o que não é imagem pelo conteúdo, vazio e acima de 5 MB, sem deixar mensagem nem arquivo", async () => {
    const c = await cena();
    const texto = new TextEncoder().encode("isto é um texto, não uma imagem.png");
    for (const bytes of [texto, new Uint8Array(0), pngDe(5_242_881)]) {
      expect(await o.sec.gravarMensagemComFoto(c.empresa, c.conv.id, "foto", { bytes })).toEqual({
        ok: false,
        motivo: "dado_invalido",
      });
    }
    expect(await contar(a, c.empresa, "mensagens")).toBe(0);
    expect(await contar(a, c.empresa, "fotos_orcamento")).toBe(0);
  });

  it("até 5 fotos por conversa: a sexta é recusada e a mensagem dela não fica", async () => {
    const c = await cena();
    for (let i = 1; i <= 5; i += 1) {
      const r = await o.sec.gravarMensagemComFoto(c.empresa, c.conv.id, `foto ${i}`, {
        bytes: pngDe(40 + i),
      });
      expect(r.ok, `foto ${i}`).toBe(true);
    }
    expect(
      await o.sec.gravarMensagemComFoto(c.empresa, c.conv.id, "foto 6", { bytes: pngDe() }),
    ).toEqual({
      ok: false,
      motivo: "limite_fotos",
    });
    expect(await contar(a, c.empresa, "mensagens")).toBe(5);
    expect(await contar(a, c.empresa, "fotos_orcamento")).toBe(5);
  });

  it("id externo repetido é duplicada (R6) e não grava a foto de novo", async () => {
    const c = await cena();
    const um = await o.sec.gravarMensagemComFoto(
      c.empresa,
      c.conv.id,
      "foto",
      { bytes: pngDe() },
      "wamid.1",
    );
    const dois = await o.sec.gravarMensagemComFoto(
      c.empresa,
      c.conv.id,
      "foto",
      { bytes: pngDe() },
      "wamid.1",
    );
    expect(um.ok).toBe(true);
    expect(dois).toEqual({ ok: false, motivo: "duplicada" });
    expect(await contar(a, c.empresa, "fotos_orcamento")).toBe(1);
  });

  it("conversa de outra empresa: dado_invalido (R2)", async () => {
    const c = await cena();
    const outra = await semearEmpresa(a, { nome: "Outra" });
    expect(await o.sec.gravarMensagemComFoto(outra, c.conv.id, "foto", { bytes: pngDe() })).toEqual(
      {
        ok: false,
        motivo: "dado_invalido",
      },
    );
    expect(await contar(a, c.empresa, "fotos_orcamento")).toBe(0);
  });

  it("sem armazenamento (produção sem Object Storage): sem_armazenamento e nada gravado", async () => {
    const c = await cena();
    const sem = await orcamentosDe(a, undefined, null);
    try {
      expect(
        await sem.sec.gravarMensagemComFoto(c.empresa, c.conv.id, "foto", { bytes: pngDe() }),
      ).toEqual({
        ok: false,
        motivo: "sem_armazenamento",
      });
      expect(await contar(a, c.empresa, "mensagens")).toBe(0);
    } finally {
      await apagarPasta(sem);
    }
  });
});

describe("OA20b. vencerOrcamentos (a passagem preguiçosa)", () => {
  it("passa a vencido só o enviado cujo prazo passou, da empresa pedida, e é idempotente", async () => {
    const c = await cena();
    const velho = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, velho, c.conta);
    await vencerPrazo(a, c.empresa, velho);
    const vivo = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, vivo, c.conta);
    const outra = await semearEmpresa(a, { nome: "Outra" });
    expect(await o.sec.vencerOrcamentos(c.empresa)).toBe(1);
    expect(await o.sec.vencerOrcamentos(c.empresa)).toBe(0);
    expect((await orcamentoDoBanco(a, c.empresa, velho)).estado).toBe("vencido");
    expect((await orcamentoDoBanco(a, c.empresa, vivo)).estado).toBe("enviado");
    expect(await o.sec.vencerOrcamentos(outra)).toBe(0);
    expect(await o.sec.vencerOrcamentos("torto" as never)).toBe(0);
    const trilha = await auditoriaDe(a, c.empresa, "orcamentos", velho);
    expect(trilha[trilha.length - 1]?.ator_id).toBe(ATOR_SECRETARIA);
  });

  it("envelhecer o orçamento inteiro (criado, enviado e validade) mantém a regra de validade depois do envio", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, id, c.conta, { dias: 1 });
    await envelhecerOrcamento(a, c.empresa, id, 3 * 24 * 60);
    expect(await o.sec.vencerOrcamentos(c.empresa)).toBe(1);
    expect(rotuloDeHoje(0)).toMatch(/^\d{2}\/\d{2}$/);
  });
});
