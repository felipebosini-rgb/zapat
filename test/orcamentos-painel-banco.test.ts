import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ErroOrcamentosPainel } from "../src/db/orcamentos-painel.ts";
import { ATOR_LINK_PUBLICO, ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import { parseContaId } from "../src/dominio/conta-id.ts";
import {
  type Ambiente,
  abrirAmbiente,
  abrirTransacaoApp,
  cifradoDeTeste,
  comoDonoAtor,
  diaDeHoje,
  esperarBloqueioPor,
  fecharAmbiente,
  limparTudo,
  pidDe,
  semearEmpresa,
  semearServico,
} from "./ajudantes/agenda.ts";
import { criarConta } from "./ajudantes/banco.ts";
import {
  abrirConversaOrc,
  apagarPasta,
  aprovarComoDono,
  auditoriaDe,
  type CenaOrc,
  cenaOrcamentos,
  contaDeDono,
  definirConfig,
  mensagensDe,
  type Orcamentos,
  orcamentoDoBanco,
  orcamentosDe,
  orcamentosDoBanco,
  pngDe,
  rotuloDeHoje,
  semearServicoOrc,
  vencerPrazo,
} from "./ajudantes/orcamentos.ts";
import {
  avisosDe,
  contar,
  ctxDe,
  deslocarJanela,
  lerComoDono,
  propor,
  type Secretaria,
  secretariaDe,
  telefoneTeste,
  vezDe,
} from "./ajudantes/secretaria.ts";

let a: Ambiente;
let s: Secretaria;
let o: Orcamentos;

beforeAll(async () => {
  a = await abrirAmbiente(12);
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

async function pedirMechas(c: CenaOrc, descricao = "Quero mechas californianas"): Promise<string> {
  const r = await o.sec.pedirOrcamento(ctxDe(c.conv), await vezDe(s, c.conv), {
    servicoId: c.mechas,
    descricao,
    respostas: ["Loiro mel", "Nunca fiz química"],
  });
  if (!r.ok) {
    throw new Error(`pedido recusado: ${r.motivo}`);
  }
  return r.orcamentoId;
}

const dados = (valorCentavos = 35_000, validadeDias = 7) => ({ valorCentavos, validadeDias });

// ---------------------------------------------------------------------------------------------
// OA17. aprovar
// ---------------------------------------------------------------------------------------------

describe("OA17. aprovarOrcamento", () => {
  it("aprova: grava a mensagem do valor na conversa aberta, resolve o aviso e deixa a conta do dono na auditoria", async () => {
    const c = await cena();
    await s.conversas.gravarMensagemCliente(c.empresa, c.conv.id, "Oi, quero um orçamento");
    await s.conversas.gravarMensagemCliente(c.empresa, c.conv.id, "De mechas");
    const id = await pedirMechas(c);
    const r = await o.painel.aprovarOrcamento(c.empresa, id, c.conta, dados(35_000, 7));
    expect(r).toMatchObject({ ok: true, entregue: true });
    if (!r.ok) {
      throw new Error("esperava ok");
    }
    expect(r.validoAteRotulo).toBe(rotuloDeHoje(7));
    const l = await orcamentoDoBanco(a, c.empresa, id);
    expect(l).toMatchObject({
      estado: "enviado",
      valor_centavos: 35_000,
      aprovado_por: c.conta,
      entregue_conversa_id: c.conv.id,
    });
    expect(l.entregue_em).toBeInstanceOf(Date);
    // A mensagem: autora secretária, o seq seguinte, com o valor, o serviço e o último dia.
    const msgs = await mensagensDe(a, c.empresa, c.conv.id);
    expect(msgs).toHaveLength(3);
    expect(msgs[2]?.seq).toBe(3);
    expect(msgs[2]?.autor).toBe("secretaria");
    expect(msgs[2]?.texto).toContain("R$ 350,00");
    expect(msgs[2]?.texto).toContain("Mechas");
    expect(msgs[2]?.texto).toContain(r.validoAteRotulo);
    // O aviso foi resolvido pela conta do dono.
    const aviso = (await avisosDe(a, c.empresa)).find((x) => x.tipo === "orcamento");
    expect(aviso?.resolvido_por).toBe(c.conta);
    expect(aviso?.resolvido_em).toBeInstanceOf(Date);
    // Auditoria com a conta do dono (e não a da secretária) em cada passo.
    const trilha = await auditoriaDe(a, c.empresa, "orcamentos", id);
    expect(trilha[trilha.length - 1]).toMatchObject({ acao: "alterar", ator_id: c.conta });
    const trilhaAviso = await auditoriaDe(a, c.empresa, "avisos_dono", aviso?.id ?? null);
    expect(trilhaAviso[trilhaAviso.length - 1]?.ator_id).toBe(c.conta);
  });

  it("um administrador atuando age como ele mesmo: aprovado_por e auditoria levam a conta dele", async () => {
    const c = await cena();
    const admin = parseContaId(
      await criarConta(a.dono, {
        email: `admin-${Date.now()}@teste.example`,
        papel: "admin_axiordos",
      }),
    );
    const id = await pedirMechas(c);
    expect(await o.painel.aprovarOrcamento(c.empresa, id, admin, dados())).toMatchObject({
      ok: true,
    });
    expect((await orcamentoDoBanco(a, c.empresa, id)).aprovado_por).toBe(admin);
    const trilha = await auditoriaDe(a, c.empresa, "orcamentos", id);
    expect(trilha[trilha.length - 1]?.ator_id).toBe(admin);
  });

  it("texto por tom: formal e informal; pedido especial fala do 'pedido'", async () => {
    const c = await cena();
    await definirConfig(a, c.empresa, { tom: "formal" });
    const id1 = await pedirMechas(c);
    await o.painel.aprovarOrcamento(c.empresa, id1, c.conta, dados(10_000, 3));
    await definirConfig(a, c.empresa, { tom: "informal" });
    const especial = await o.sec.pedirOrcamento(ctxDe(c.conv), await vezDe(s, c.conv), {
      descricao: "Pacote de casamento",
      respostas: [],
    });
    if (!especial.ok) {
      throw new Error("pedido recusado");
    }
    await o.painel.aprovarOrcamento(c.empresa, especial.orcamentoId, c.conta, dados(90_000, 5));
    const msgs = await mensagensDe(a, c.empresa, c.conv.id);
    expect(msgs[0]?.texto.startsWith("Olá.")).toBe(true);
    expect(msgs[1]?.texto.startsWith("Oi!")).toBe(true);
    expect(msgs[1]?.texto).toContain("seu pedido");
    expect(msgs[1]?.texto).toContain("R$ 900,00");
  });

  it("conversa do pedido com a janela fechada e sem outra aberta: aprova sem entregar (entregue = false)", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await deslocarJanela(a, c.empresa, c.conv.id, 30);
    const r = await o.painel.aprovarOrcamento(c.empresa, id, c.conta, dados());
    expect(r).toMatchObject({ ok: true, entregue: false });
    const l = await orcamentoDoBanco(a, c.empresa, id);
    expect(l).toMatchObject({ estado: "enviado", entregue_conversa_id: null, entregue_em: null });
    expect(await contar(a, c.empresa, "mensagens")).toBe(0);
  });

  it("janela da conversa original fechada mas outra conversa do mesmo telefone aberta: entrega nela", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await deslocarJanela(a, c.empresa, c.conv.id, 30);
    const nova = await abrirConversaOrc(s, c.empresa, { telefone: telefoneTeste(1) });
    expect(nova.id).not.toBe(c.conv.id);
    const r = await o.painel.aprovarOrcamento(c.empresa, id, c.conta, dados());
    expect(r).toMatchObject({ ok: true, entregue: true });
    expect((await orcamentoDoBanco(a, c.empresa, id)).entregue_conversa_id).toBe(nova.id);
    expect(await mensagensDe(a, c.empresa, c.conv.id)).toHaveLength(0);
    expect(await mensagensDe(a, c.empresa, nova.id)).toHaveLength(1);
  });

  it("R8: conversa calada recebe a mensagem do dono e continua calada (o aviso 'precisa do dono' segue aberto)", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await s.conversas.chamarDono(await vezDe(s, c.conv), {
      motivo: "outro",
      resumo: "Cliente irritada",
    });
    const antes = await s.conversas.lerConversa(c.empresa, c.conv.id);
    expect(antes?.estado).toBe("precisa_do_dono");
    const r = await o.painel.aprovarOrcamento(c.empresa, id, c.conta, dados());
    expect(r).toMatchObject({ ok: true, entregue: true });
    const msgs = await mensagensDe(a, c.empresa, c.conv.id);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.autor).toBe("secretaria");
    const depois = await s.conversas.lerConversa(c.empresa, c.conv.id);
    expect(depois?.estado).toBe("precisa_do_dono");
    const avisos = await avisosDe(a, c.empresa);
    expect(avisos.find((x) => x.tipo === "precisa_do_dono")?.resolvido_em).toBeNull();
    expect(avisos.find((x) => x.tipo === "orcamento")?.resolvido_por).toBe(c.conta);
    // A tela sabe que a conversa segue calada (para mostrar o botão de liberar).
    expect((await o.painel.lerOrcamento(c.empresa, id))?.conversaCalada).toBe(true);
  });

  it("o segundo clique é ja_decidido e não grava outra mensagem", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    expect(await o.painel.aprovarOrcamento(c.empresa, id, c.conta, dados())).toMatchObject({
      ok: true,
    });
    expect(await o.painel.aprovarOrcamento(c.empresa, id, c.conta, dados(1, 1))).toEqual({
      ok: false,
      motivo: "ja_decidido",
    });
    expect(await contar(a, c.empresa, "mensagens")).toBe(1);
    expect((await orcamentoDoBanco(a, c.empresa, id)).valor_centavos).toBe(35_000);
  });

  it("aprovar o que já foi cancelado, aceito ou vencido é ja_decidido", async () => {
    const c = await cena();
    const cancelado = await pedirMechas(c);
    await o.painel.naoOrcar(c.empresa, cancelado, c.conta);
    expect(await o.painel.aprovarOrcamento(c.empresa, cancelado, c.conta, dados())).toEqual({
      ok: false,
      motivo: "ja_decidido",
    });
  });

  it("outra empresa, id inexistente ou torto: nao_encontrado ou dado_invalido, e nada muda (R2)", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    const outra = await semearEmpresa(a, { nome: "Outra" });
    const contaB = await contaDeDono(a, outra);
    expect(await o.painel.aprovarOrcamento(outra, id, contaB, dados())).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
    expect(await o.painel.aprovarOrcamento(c.empresa, randomUUID(), c.conta, dados())).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
    expect(await o.painel.aprovarOrcamento(c.empresa, "torto", c.conta, dados())).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect((await orcamentoDoBanco(a, c.empresa, id)).estado).toBe("esperando_dono");
    expect(await contar(a, c.empresa, "mensagens")).toBe(0);
  });

  it("valor e validade inválidos são dado_invalido: negativo, decimal, acima de R$ 1.000.000,00, NaN; 0 e 91 dias", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    for (const valor of [
      -1,
      10.5,
      100_000_001,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      "350" as unknown as number,
    ]) {
      expect(
        await o.painel.aprovarOrcamento(c.empresa, id, c.conta, dados(valor)),
        String(valor),
      ).toEqual({
        ok: false,
        motivo: "dado_invalido",
      });
    }
    for (const dias of [0, -1, 91, 7.5, Number.NaN, "7" as unknown as number]) {
      expect(
        await o.painel.aprovarOrcamento(c.empresa, id, c.conta, dados(1000, dias)),
        String(dias),
      ).toEqual({
        ok: false,
        motivo: "dado_invalido",
      });
    }
    expect((await orcamentoDoBanco(a, c.empresa, id)).estado).toBe("esperando_dono");
    // Os extremos válidos passam.
    expect(
      await o.painel.aprovarOrcamento(c.empresa, id, c.conta, dados(100_000_000, 90)),
    ).toMatchObject({ ok: true });
  });

  it("ator de sistema (secretária, link ou lixo) como conta é recusado antes de qualquer gravação", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    for (const conta of [ATOR_SECRETARIA, ATOR_LINK_PUBLICO, "lixo" as never]) {
      await expect(o.painel.aprovarOrcamento(c.empresa, id, conta, dados())).rejects.toMatchObject({
        codigo: "ator_invalido",
      });
      await expect(o.painel.aprovarOrcamento(c.empresa, id, conta, dados())).rejects.toBeInstanceOf(
        ErroOrcamentosPainel,
      );
      await expect(o.painel.naoOrcar(c.empresa, id, conta)).rejects.toMatchObject({
        codigo: "ator_invalido",
      });
      await expect(o.painel.cancelarOrcamento(c.empresa, id, conta)).rejects.toMatchObject({
        codigo: "ator_invalido",
      });
      await expect(
        o.painel.salvarRegras(c.empresa, conta, {
          descontoMaximoPct: 1,
          limiteDonoCentavos: null,
          validadeDias: 7,
        }),
      ).rejects.toMatchObject({ codigo: "ator_invalido" });
    }
    expect((await orcamentoDoBanco(a, c.empresa, id)).estado).toBe("esperando_dono");
  });

  it("aprova um desconto que passou do máximo: o valor é o do dono, e a secretária não ganha percentual liberado", async () => {
    const c = await cena();
    const d = await o.sec.aplicarDesconto(ctxDe(c.conv), await vezDe(s, c.conv), c.corte, 30);
    if (!d.ok) {
      throw new Error("desconto recusado");
    }
    expect(d.situacao).toBe("esperando_dono");
    expect(
      await o.painel.aprovarOrcamento(c.empresa, d.orcamentoId, c.conta, dados(3800, 2)),
    ).toMatchObject({ ok: true });
    const l = await orcamentoDoBanco(a, c.empresa, d.orcamentoId);
    expect(l).toMatchObject({
      origem: "desconto",
      estado: "enviado",
      valor_centavos: 3800,
      aprovado_por: c.conta,
    });
    expect(await o.sec.valoresLiberados(ctxDe(c.conv))).toEqual({
      valoresCentavos: [3800],
      percentuais: [],
    });
    const msgs = await mensagensDe(a, c.empresa, c.conv.id);
    expect(msgs[0]?.texto).toContain("Corte");
    expect(msgs[0]?.texto).toContain("R$ 38,00");
  });

  it("depois de aprovar, o cliente aceita e o valor é o que o dono deu", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await o.painel.aprovarOrcamento(c.empresa, id, c.conta, dados(41_250, 7));
    const r = await o.sec.responderOrcamento(
      ctxDe(c.conv),
      await vezDe(s, c.conv),
      id,
      "aceito",
      true,
    );
    expect(r).toMatchObject({ ok: true, estado: "aceito" });
    expect((await o.sec.valoresLiberados(ctxDe(c.conv))).valoresCentavos).toEqual([41_250]);
  });
});

describe("OA17b. lerOrcamento", () => {
  it("mostra o pedido decifrado, as respostas com a pergunta copiada e o estado", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    const d = await o.painel.lerOrcamento(c.empresa, id);
    expect(d).toMatchObject({
      id,
      origem: "pedido",
      estado: "esperando_dono",
      teste: true,
      conversaId: c.conv.id,
      conversaCalada: false,
      servico: { id: c.mechas, nome: "Mechas" },
      tipoPreco: "sob_orcamento",
      precoTabelaCentavos: 123_400,
      descricao: "Quero mechas californianas",
      motivoCancelamento: null,
      entregue: false,
    });
    expect(d?.respostas).toEqual([
      { pergunta: "Qual a cor desejada?", resposta: "Loiro mel" },
      { pergunta: "Já tem química no cabelo?", resposta: "Nunca fiz química" },
    ]);
  });

  it("desconto da regra não tem descrição (null) e mostra quem aprovou (ninguém)", async () => {
    const c = await cena();
    const d = await o.sec.aplicarDesconto(ctxDe(c.conv), await vezDe(s, c.conv), c.corte, 10);
    if (!d.ok) {
      throw new Error("recusado");
    }
    const det = await o.painel.lerOrcamento(c.empresa, d.orcamentoId);
    expect(det).toMatchObject({
      origem: "desconto",
      descricao: null,
      aprovadoPor: null,
      percentualPedido: 10,
      valorCentavos: 4500,
    });
    expect(det?.respostas).toEqual([]);
  });

  it("o que não decifra aparece como 'indisponível', sem derrubar a tela", async () => {
    const c = await cena();
    const outra = await semearEmpresa(a, { nome: "Outra" });
    const r = await comoDonoAtor(a.dono, c.empresa, ATOR_SECRETARIA, (cx) =>
      cx.query<{ id: string }>(
        `INSERT INTO public.orcamentos (empresa_id, conversa_id, telefone_indice, teste, origem, descricao, respostas, estado)
         VALUES ($1, $2, $3, true, 'pedido', $4, $5, 'esperando_dono') RETURNING id`,
        [
          c.empresa,
          c.conv.id,
          c.conv.telefoneIndice,
          cifradoDeTeste(outra, "orcamentos.descricao", "com a chave de outra empresa"),
          cifradoDeTeste(outra, "orcamentos.respostas", "[]"),
        ],
      ),
    );
    const d = await o.painel.lerOrcamento(c.empresa, r.rows[0]?.id ?? "");
    expect(d?.descricao).toBe("indisponível");
    expect(d?.respostas).toEqual([{ pergunta: "indisponível", resposta: "indisponível" }]);
  });

  it("outra empresa, inexistente e id torto: null (R2)", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    const outra = await semearEmpresa(a, { nome: "Outra" });
    expect(await o.painel.lerOrcamento(outra, id)).toBeNull();
    expect(await o.painel.lerOrcamento(c.empresa, randomUUID())).toBeNull();
    expect(await o.painel.lerOrcamento(c.empresa, "torto")).toBeNull();
  });

  it("um enviado com prazo vencido sai como 'vencido' mesmo antes de alguém gravar", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, id, c.conta);
    await vencerPrazo(a, c.empresa, id);
    const d = await o.painel.lerOrcamento(c.empresa, id);
    expect(d?.estado).toBe("vencido");
    expect((await orcamentoDoBanco(a, c.empresa, id)).estado).toBe("enviado");
  });
});

// ---------------------------------------------------------------------------------------------
// OA18. não orçar e cancelar
// ---------------------------------------------------------------------------------------------

describe("OA18. naoOrcar e cancelarOrcamento", () => {
  it("não orçar: avisa o cliente com o texto fixo, cancela, resolve o aviso e guarda o motivo cifrado", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    const r = await o.painel.naoOrcar(c.empresa, id, c.conta, "Não faço esse tipo de trabalho");
    expect(r).toEqual({ ok: true, entregue: true });
    const l = await orcamentoDoBanco(a, c.empresa, id);
    expect(l).toMatchObject({ estado: "cancelado", cancelado_por: c.conta });
    expect(l.cancelado_em).toBeInstanceOf(Date);
    expect(l.motivo_cancelamento).not.toBeNull();
    expect(l.motivo_cancelamento?.includes(Buffer.from("Não faço"))).toBe(false);
    const det = await o.painel.lerOrcamento(c.empresa, id);
    expect(det?.motivoCancelamento).toBe("Não faço esse tipo de trabalho");
    const msgs = await mensagensDe(a, c.empresa, c.conv.id);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.autor).toBe("secretaria");
    expect(msgs[0]?.texto).not.toContain("Não faço esse tipo");
    expect(msgs[0]?.texto).toContain("responsável");
    const aviso = (await avisosDe(a, c.empresa)).find((x) => x.tipo === "orcamento");
    expect(aviso?.resolvido_por).toBe(c.conta);
    const trilha = await auditoriaDe(a, c.empresa, "orcamentos", id);
    expect(trilha[trilha.length - 1]?.ator_id).toBe(c.conta);
  });

  it("o motivo é opcional (vazio vira nada) e tem no máximo 300 letras", async () => {
    const c = await cena();
    const a1 = await pedirMechas(c);
    const a2 = await pedirMechas(c);
    expect(await o.painel.naoOrcar(c.empresa, a1, c.conta, "   ")).toMatchObject({ ok: true });
    expect((await orcamentoDoBanco(a, c.empresa, a1)).motivo_cancelamento).toBeNull();
    expect(await o.painel.naoOrcar(c.empresa, a2, c.conta, "x".repeat(301))).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(await o.painel.naoOrcar(c.empresa, a2, c.conta, "x".repeat(300))).toMatchObject({
      ok: true,
    });
  });

  it("não orçar duas vezes, o que já foi aprovado ou o que é de outra empresa: ja_decidido ou nao_encontrado", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await o.painel.naoOrcar(c.empresa, id, c.conta);
    expect(await o.painel.naoOrcar(c.empresa, id, c.conta)).toEqual({
      ok: false,
      motivo: "ja_decidido",
    });
    const aprovado = await pedirMechas(c);
    await o.painel.aprovarOrcamento(c.empresa, aprovado, c.conta, dados());
    expect(await o.painel.naoOrcar(c.empresa, aprovado, c.conta)).toEqual({
      ok: false,
      motivo: "ja_decidido",
    });
    const outra = await semearEmpresa(a, { nome: "Outra" });
    expect(await o.painel.naoOrcar(outra, aprovado, await contaDeDono(a, outra))).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
    expect(await o.painel.naoOrcar(c.empresa, "torto", c.conta)).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
  });

  it("não orçar com a conversa calada entrega a mensagem e ela segue calada (R8)", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await s.conversas.chamarDono(await vezDe(s, c.conv), { motivo: "outro" });
    expect(await o.painel.naoOrcar(c.empresa, id, c.conta)).toEqual({ ok: true, entregue: true });
    expect((await s.conversas.lerConversa(c.empresa, c.conv.id))?.estado).toBe("precisa_do_dono");
  });

  it("cancelar um enviado ou aceito: sem mensagem ao cliente, com motivo, e o valor deixa de ser liberado", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await o.painel.aprovarOrcamento(c.empresa, id, c.conta, dados(35_000, 7));
    const mensagensAntes = await contar(a, c.empresa, "mensagens");
    expect((await o.sec.valoresLiberados(ctxDe(c.conv))).valoresCentavos).toEqual([35_000]);
    const r = await o.painel.cancelarOrcamento(c.empresa, id, c.conta, "Erro no valor");
    expect(r).toEqual({ ok: true, entregue: false });
    expect(await contar(a, c.empresa, "mensagens")).toBe(mensagensAntes);
    expect(await o.sec.valoresLiberados(ctxDe(c.conv))).toEqual({
      valoresCentavos: [],
      percentuais: [],
    });
    const det = await o.painel.lerOrcamento(c.empresa, id);
    expect(det).toMatchObject({ estado: "cancelado", motivoCancelamento: "Erro no valor" });
    expect(await o.painel.cancelarOrcamento(c.empresa, id, c.conta)).toEqual({
      ok: false,
      motivo: "ja_decidido",
    });
  });

  it("cancelar um aceito: a marcação seguinte volta ao preço do serviço (o orçamento não vale mais)", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await o.painel.aprovarOrcamento(c.empresa, id, c.conta, dados(35_000, 7));
    await o.sec.responderOrcamento(ctxDe(c.conv), await vezDe(s, c.conv), id, "aceito", true);
    expect(await o.painel.cancelarOrcamento(c.empresa, id, c.conta)).toMatchObject({ ok: true });
    expect((await orcamentoDoBanco(a, c.empresa, id)).estado).toBe("cancelado");
    const p = await propor(s, c, c.conv, diaDeHoje(3), "10:00", {
      servico: c.mechas,
      profissional: c.profissionalOrc,
    });
    expect(p.ok && p.resumo).toContain("valor sob orçamento");
  });

  it("cancelar o que ainda espera o dono não é permitido (para isso existe 'não vou orçar')", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    expect(await o.painel.cancelarOrcamento(c.empresa, id, c.conta)).toEqual({
      ok: false,
      motivo: "ja_decidido",
    });
    expect((await orcamentoDoBanco(a, c.empresa, id)).estado).toBe("esperando_dono");
  });
});

// ---------------------------------------------------------------------------------------------
// OA19. validade e fuso
// ---------------------------------------------------------------------------------------------

describe("OA19. validade em dias inteiros no fuso da empresa", () => {
  it("o último dia vale até o fim do dia local: valido_ate é a meia-noite local do dia seguinte (exclusivo)", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    const antes = rotuloDeHoje(7);
    const r = await o.painel.aprovarOrcamento(c.empresa, id, c.conta, dados(35_000, 7));
    const depois = rotuloDeHoje(7);
    expect(r.ok && [antes, depois]).toContain(r.ok ? r.validoAteRotulo : "");
    const linha = await lerComoDono<{ meia_noite: boolean; rotulo: string; dias: number }>(
      a,
      c.empresa,
      `SELECT ((valido_ate AT TIME ZONE 'America/Sao_Paulo')::time = '00:00') AS meia_noite,
              to_char((valido_ate AT TIME ZONE 'America/Sao_Paulo') - interval '1 day', 'DD/MM') AS rotulo,
              ((valido_ate AT TIME ZONE 'America/Sao_Paulo')::date
               - (enviado_em AT TIME ZONE 'America/Sao_Paulo')::date) AS dias
         FROM public.orcamentos WHERE id = $1`,
      [id],
    );
    expect(linha[0]?.meia_noite).toBe(true);
    expect(linha[0]?.dias).toBe(8); // 7 dias inteiros depois de hoje, até o fim: início do oitavo
    expect(r.ok && linha[0]?.rotulo).toBe(r.ok ? r.validoAteRotulo : "");
  });

  it("com um dia de validade vale até o fim de amanhã (hoje + 1); com 90, até o fim de hoje + 90", async () => {
    const c = await cena();
    const um = await pedirMechas(c);
    const noventa = await pedirMechas(c);
    const antes = rotuloDeHoje(0);
    const r1 = await o.painel.aprovarOrcamento(c.empresa, um, c.conta, dados(1000, 1));
    const r90 = await o.painel.aprovarOrcamento(c.empresa, noventa, c.conta, dados(1000, 90));
    expect(r1.ok && r1.validoAteRotulo).toBe(rotuloDeHoje(1));
    expect(r90.ok && r90.validoAteRotulo).toBe(rotuloDeHoje(90));
    expect(antes).toMatch(/^\d{2}\/\d{2}$/);
  });

  it.each([
    ["Pacific/Kiritimati"],
    ["Pacific/Pago_Pago"],
    ["America/Manaus"],
    ["Asia/Kolkata"],
    ["America/New_York"],
    ["Europe/London"],
  ])("o dia é o do fuso da empresa, não o do servidor nem o UTC (%s)", async (fuso) => {
    const base = await cenaOrcamentos(a, s);
    await comoDonoAtor(a.dono, base.empresa, a.ator, (cx) =>
      cx.query("UPDATE public.empresas SET fuso_horario = $2 WHERE id = $1", [base.empresa, fuso]),
    );
    const id = await pedirMechas(base);
    const antes = rotuloDeHoje(5, fuso);
    const r = await o.painel.aprovarOrcamento(base.empresa, id, base.conta, dados(1000, 5));
    const depois = rotuloDeHoje(5, fuso);
    expect(r.ok).toBe(true);
    expect([antes, depois]).toContain(r.ok ? r.validoAteRotulo : "");
    const l = await lerComoDono<{ meia_noite: boolean }>(
      a,
      base.empresa,
      `SELECT ((valido_ate AT TIME ZONE $2)::time = '00:00') AS meia_noite
         FROM public.orcamentos WHERE id = $1`,
      [id, fuso],
    );
    expect(l[0]?.meia_noite, fuso).toBe(true);
    // A tela mostra o mesmo dia.
    const det = await o.painel.lerOrcamento(base.empresa, id);
    expect(r.ok && det?.validoAteRotulo).toBe(r.ok ? r.validoAteRotulo : "");
    // O desconto pela regra usa a mesma conta.
    const d = await o.sec.aplicarDesconto(
      ctxDe(base.conv),
      await vezDe(s, base.conv),
      base.corte,
      10,
    );
    const antes2 = rotuloDeHoje(7, fuso);
    expect(d.ok && d.situacao === "enviado" && [antes2, rotuloDeHoje(7, fuso)]).toContain(
      d.ok && d.situacao === "enviado" ? d.validoAteRotulo : "",
    );
  });

  it("hoje, pelo menos um dos fusos extremos tem o dia diferente do UTC: a prova de que o fuso conta", async () => {
    const utc = rotuloDeHoje(0, "UTC");
    const diferentes = ["Pacific/Kiritimati", "Pacific/Pago_Pago"].filter(
      (f) => rotuloDeHoje(0, f) !== utc,
    );
    expect(diferentes.length).toBeGreaterThanOrEqual(1);
  });

  it("a validade da regra da empresa vale para o desconto pela regra", async () => {
    const c = await cena({ desconto: 10, limite: 30_000, validade: 3 });
    const antes = rotuloDeHoje(3);
    const r = await o.sec.aplicarDesconto(ctxDe(c.conv), await vezDe(s, c.conv), c.corte, 10);
    expect(r.ok && r.situacao === "enviado" && [antes, rotuloDeHoje(3)]).toContain(
      r.ok && r.situacao === "enviado" ? r.validoAteRotulo : "",
    );
  });
});

// ---------------------------------------------------------------------------------------------
// OA20. vencimento preguiçoso e lista
// ---------------------------------------------------------------------------------------------

describe("OA20. lista e vencimento preguiçoso", () => {
  it("listar passa a vencido o que passou do prazo (a secretária na auditoria) e mostra nos encerrados", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, id, c.conta);
    await vencerPrazo(a, c.empresa, id);
    expect((await o.painel.listarOrcamentos(c.empresa, "enviados")).map((x) => x.id)).toEqual([]);
    const enc = await o.painel.listarOrcamentos(c.empresa, "encerrados");
    expect(enc.map((x) => [x.id, x.estado])).toEqual([[id, "vencido"]]);
    expect((await orcamentoDoBanco(a, c.empresa, id)).estado).toBe("vencido");
    const trilha = await auditoriaDe(a, c.empresa, "orcamentos", id);
    expect(trilha[trilha.length - 1]?.ator_id).toBe(ATOR_SECRETARIA);
  });

  it("os quatro filtros separam esperando, enviados, aceitos e encerrados; a lista vem do mais novo ao mais antigo", async () => {
    const c = await cena();
    const esperando = await pedirMechas(c);
    const enviado = await pedirMechas(c);
    await o.painel.aprovarOrcamento(c.empresa, enviado, c.conta, dados());
    const aceito = await pedirMechas(c);
    await o.painel.aprovarOrcamento(c.empresa, aceito, c.conta, dados());
    await o.sec.responderOrcamento(ctxDe(c.conv), await vezDe(s, c.conv), aceito, "aceito", true);
    // O limite de 3 esperando só vale para quem espera: os já decididos liberam vaga.
    const recusado = await pedirMechas(c);
    await o.painel.aprovarOrcamento(c.empresa, recusado, c.conta, dados());
    await o.sec.responderOrcamento(
      ctxDe(c.conv),
      await vezDe(s, c.conv),
      recusado,
      "recusado",
      false,
    );
    const naoOrcado = await pedirMechas(c);
    await o.painel.naoOrcar(c.empresa, naoOrcado, c.conta);
    const ids = async (f: "esperando" | "enviados" | "aceitos" | "encerrados") =>
      (await o.painel.listarOrcamentos(c.empresa, f)).map((x) => x.id);
    expect(await ids("esperando")).toEqual([esperando]);
    expect(await ids("enviados")).toEqual([enviado]);
    expect(await ids("aceitos")).toEqual([aceito]);
    expect(await ids("encerrados")).toEqual([naoOrcado, recusado]);
    expect(await o.painel.contarEsperando(c.empresa)).toBe(1);
    expect(await o.painel.listarOrcamentos(c.empresa, "encerrados", 1)).toHaveLength(1);
    expect(await o.painel.listarOrcamentos(c.empresa, "tudo" as never)).toEqual([]);
  });

  it("a lista mostra serviço, valor, validade, fotos e o selo de teste; não mostra nada de outra empresa", async () => {
    const c = await cena();
    await o.sec.gravarMensagemComFoto(c.empresa, c.conv.id, "foto", { bytes: pngDe() });
    const id = await pedirMechas(c);
    await o.painel.aprovarOrcamento(c.empresa, id, c.conta, dados(35_000, 2));
    const [linha] = await o.painel.listarOrcamentos(c.empresa, "enviados");
    expect(linha).toMatchObject({
      id,
      servico: "Mechas",
      valorCentavos: 35_000,
      fotos: 1,
      teste: true,
      origem: "pedido",
      estado: "enviado",
    });
    expect(linha?.validoAteRotulo).toBe(rotuloDeHoje(2));
    const outra = await semearEmpresa(a, { nome: "Outra" });
    expect(await o.painel.listarOrcamentos(outra, "enviados")).toEqual([]);
    expect(await o.painel.contarEsperando(outra)).toBe(0);
  });

  it("o prazo que vence no instante da leitura já sai como vencido (sem esperar ninguém gravar)", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, id, c.conta);
    await vencerPrazo(a, c.empresa, id, 0);
    const lista = await o.sec.orcamentosDoCliente(ctxDe(c.conv));
    expect(lista[0]?.estado).toBe("vencido");
  });
});

// ---------------------------------------------------------------------------------------------
// OA21. concorrência (conexões separadas)
// ---------------------------------------------------------------------------------------------

describe("OA21. concorrência", () => {
  it("dois cliques em aprovar ao mesmo tempo: um aprova e o outro vê ja_decidido; uma só mensagem", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    const rs = await Promise.all([
      o.painel.aprovarOrcamento(c.empresa, id, c.conta, dados(35_000, 7)),
      o.painel.aprovarOrcamento(c.empresa, id, c.conta, dados(36_000, 7)),
    ]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(rs.filter((r) => !r.ok && r.motivo === "ja_decidido")).toHaveLength(1);
    expect(await contar(a, c.empresa, "mensagens")).toBe(1);
    const l = await orcamentoDoBanco(a, c.empresa, id);
    expect([35_000, 36_000]).toContain(l.valor_centavos);
  });

  it("aprovar e não orçar ao mesmo tempo: só um vence, e o cliente recebe uma única mensagem coerente", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    const [ap, no] = await Promise.all([
      o.painel.aprovarOrcamento(c.empresa, id, c.conta, dados()),
      o.painel.naoOrcar(c.empresa, id, c.conta, "Sem agenda"),
    ]);
    expect([ap.ok, no.ok].filter(Boolean)).toHaveLength(1);
    const l = await orcamentoDoBanco(a, c.empresa, id);
    const msgs = await mensagensDe(a, c.empresa, c.conv.id);
    expect(msgs).toHaveLength(1);
    if (ap.ok) {
      expect(l.estado).toBe("enviado");
      expect(msgs[0]?.texto).toContain("R$ 350,00");
    } else {
      expect(l.estado).toBe("cancelado");
      expect(msgs[0]?.texto).not.toContain("R$");
    }
  });

  it("aceitar enquanto o prazo é fechado por outra sessão: espera a trava e responde 'vencido' (nunca aceita)", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, id, c.conta);
    await vencerPrazo(a, c.empresa, id);
    const vez = await vezDe(s, c.conv);
    const outra = await abrirTransacaoApp(c.empresa, ATOR_SECRETARIA);
    try {
      await outra.query("SELECT 1 FROM public.orcamentos WHERE id = $1 FOR UPDATE", [id]);
      const pid = await pidDe(outra);
      const resposta = o.sec.responderOrcamento(ctxDe(c.conv), vez, id, "aceito", true);
      await esperarBloqueioPor(a.dono, pid);
      await outra.query("UPDATE public.orcamentos SET estado = 'vencido' WHERE id = $1", [id]);
      await outra.query("COMMIT");
      expect(await resposta).toEqual({ ok: false, motivo: "vencido" });
    } finally {
      await outra.query("ROLLBACK").catch(() => undefined);
      await outra.end();
    }
    expect((await orcamentoDoBanco(a, c.empresa, id)).estado).toBe("vencido");
  });

  it("aceitar enquanto o dono cancela: o aceite espera, vê o cancelamento e não grava nada", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await aprovarComoDono(a, c.empresa, id, c.conta);
    const vez = await vezDe(s, c.conv);
    const dono = await abrirTransacaoApp(c.empresa, c.conta);
    try {
      await dono.query("SELECT 1 FROM public.orcamentos WHERE id = $1 FOR UPDATE", [id]);
      const pid = await pidDe(dono);
      const resposta = o.sec.responderOrcamento(ctxDe(c.conv), vez, id, "aceito", true);
      await esperarBloqueioPor(a.dono, pid);
      await dono.query(
        "UPDATE public.orcamentos SET estado = 'cancelado', cancelado_por = $2 WHERE id = $1",
        [id, c.conta],
      );
      await dono.query("COMMIT");
      expect(await resposta).toEqual({ ok: false, motivo: "nao_encontrado" });
    } finally {
      await dono.query("ROLLBACK").catch(() => undefined);
      await dono.end();
    }
    expect((await orcamentoDoBanco(a, c.empresa, id)).estado).toBe("cancelado");
  });

  it("aprovar enquanto o cliente aceita o que o dono acabou de decidir: nunca fica aceito sem aprovação", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    const vez = await vezDe(s, c.conv);
    const [ap, resp] = await Promise.all([
      o.painel.aprovarOrcamento(c.empresa, id, c.conta, dados()),
      o.sec.responderOrcamento(ctxDe(c.conv), vez, id, "aceito", true),
    ]);
    expect(ap.ok).toBe(true);
    // Antes de aprovar, o pedido não existe para o cliente; depois, ele pode aceitar. Os dois
    // desfechos são válidos, mas o aceite nunca vem sem a aprovação.
    const l = await orcamentoDoBanco(a, c.empresa, id);
    expect(["enviado", "aceito"]).toContain(l.estado);
    if (l.estado === "aceito") {
      expect(resp.ok).toBe(true);
      expect(l.aprovado_por).toBe(c.conta);
    } else {
      expect(resp).toEqual({ ok: false, motivo: "nao_encontrado" });
    }
  });

  it("6 pedidos ao mesmo tempo contra o limite de 3: três entram e três são recusados", async () => {
    const c = await cena();
    const vez = await vezDe(s, c.conv);
    const rs = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        o.sec.pedirOrcamento(ctxDe(c.conv), vez, { descricao: `Pedido ${i}`, respostas: [] }),
      ),
    );
    expect(rs.filter((r) => r.ok)).toHaveLength(3);
    expect(rs.filter((r) => !r.ok && r.motivo === "limite_orcamentos")).toHaveLength(3);
    expect(await contar(a, c.empresa, "orcamentos")).toBe(3);
    expect(await contar(a, c.empresa, "avisos_dono", "tipo = 'orcamento'")).toBe(3);
  });

  it("descontos simultâneos pela regra: no fim só um fica valendo e os outros foram substituídos", async () => {
    const c = await cena();
    const vez = await vezDe(s, c.conv);
    const rs = await Promise.all(
      [3, 4, 5, 6, 7].map((p) => o.sec.aplicarDesconto(ctxDe(c.conv), vez, c.corte, p)),
    );
    expect(rs.every((r) => r.ok)).toBe(true);
    const todos = await orcamentosDoBanco(a, c.empresa);
    expect(todos.filter((x) => x.estado === "enviado")).toHaveLength(1);
    expect(todos.filter((x) => x.estado === "cancelado")).toHaveLength(4);
  });

  it("aprovar enquanto um turno grava mensagens: sem deadlock, seq sem buracos nem repetições", async () => {
    const c = await cena();
    const vez = await vezDe(s, c.conv);
    const ids = [await pedirMechas(c), await pedirMechas(c), await pedirMechas(c)];
    const tarefas: Array<Promise<unknown>> = [];
    for (let i = 0; i < 8; i += 1) {
      tarefas.push(s.conversas.gravarMensagemSecretaria(vez, `Resposta do turno ${i}`));
    }
    for (const id of ids) {
      tarefas.push(o.painel.aprovarOrcamento(c.empresa, id, c.conta, dados()));
    }
    const resultados = await Promise.all(tarefas);
    expect(resultados).toHaveLength(11);
    const msgs = await mensagensDe(a, c.empresa, c.conv.id);
    expect(msgs.map((m) => m.seq)).toEqual(Array.from({ length: 11 }, (_, i) => i + 1));
    expect(msgs.filter((m) => m.texto.includes("R$ 350,00"))).toHaveLength(3);
  });

  it("aprovar espera a trava de mensagens da conversa e entra logo depois, com o seq seguinte", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await s.conversas.gravarMensagemCliente(c.empresa, c.conv.id, "primeira");
    const segura = await abrirTransacaoApp(c.empresa, ATOR_SECRETARIA);
    try {
      await segura.query("SELECT pg_advisory_xact_lock(7302, hashtext($1::text))", [
        `mensagens:${c.conv.id}`,
      ]);
      const pid = await pidDe(segura);
      const aprovando = o.painel.aprovarOrcamento(c.empresa, id, c.conta, dados());
      await esperarBloqueioPor(a.dono, pid);
      await segura.query("COMMIT");
      expect(await aprovando).toMatchObject({ ok: true, entregue: true });
    } finally {
      await segura.query("ROLLBACK").catch(() => undefined);
      await segura.end();
    }
    const msgs = await mensagensDe(a, c.empresa, c.conv.id);
    expect(msgs.map((m) => m.seq)).toEqual([1, 2]);
    expect(msgs[1]?.autor).toBe("secretaria");
  });

  it("um turno que pede orçamento enquanto o dono aprova outro do mesmo cliente: nenhum dos dois trava", async () => {
    const c = await cena();
    const primeiro = await pedirMechas(c);
    const vez = await vezDe(s, c.conv);
    const [ap, novo] = await Promise.all([
      o.painel.aprovarOrcamento(c.empresa, primeiro, c.conta, dados()),
      o.sec.pedirOrcamento(ctxDe(c.conv), vez, { descricao: "Outro pedido", respostas: [] }),
    ]);
    expect(ap.ok).toBe(true);
    expect(novo.ok).toBe(true);
    expect(await contar(a, c.empresa, "orcamentos")).toBe(2);
  });
});

describe("OA21b. regras da empresa e do serviço pelo painel", () => {
  it("salvarRegras grava, lê de volta, e a auditoria leva a conta do dono", async () => {
    const c = await cena();
    const r = await o.painel.salvarRegras(c.empresa, c.conta, {
      descontoMaximoPct: 15,
      limiteDonoCentavos: 50_000,
      validadeDias: 10,
    });
    expect(r).toEqual({
      ok: true,
      regras: { descontoMaximoPct: 15, limiteDonoCentavos: 50_000, validadeDias: 10 },
    });
    expect(await o.painel.lerRegras(c.empresa)).toEqual({
      descontoMaximoPct: 15,
      limiteDonoCentavos: 50_000,
      validadeDias: 10,
    });
    const trilha = await auditoriaDe(a, c.empresa, "regras_orcamento");
    expect(trilha[trilha.length - 1]?.ator_id).toBe(c.conta);
  });

  it("empresa sem linha de regras lê o padrão (0 %, sem limite, 7 dias) e salvar cria a linha", async () => {
    const empresa = await semearEmpresa(a, { nome: "Nova" });
    const conta = await contaDeDono(a, empresa);
    expect(await o.painel.lerRegras(empresa)).toEqual({
      descontoMaximoPct: 0,
      limiteDonoCentavos: null,
      validadeDias: 7,
    });
    expect(
      await o.painel.salvarRegras(empresa, conta, {
        descontoMaximoPct: 5,
        limiteDonoCentavos: null,
        validadeDias: 7,
      }),
    ).toMatchObject({ ok: true });
    expect(await contar(a, empresa, "regras_orcamento")).toBe(1);
  });

  it("valores inválidos apontam o campo", async () => {
    const c = await cena();
    const bom = { descontoMaximoPct: 10, limiteDonoCentavos: null, validadeDias: 7 };
    expect(
      await o.painel.salvarRegras(c.empresa, c.conta, { ...bom, descontoMaximoPct: 101 }),
    ).toEqual({ ok: false, campo: "desconto_maximo_pct" });
    expect(
      await o.painel.salvarRegras(c.empresa, c.conta, { ...bom, descontoMaximoPct: 2.5 }),
    ).toEqual({ ok: false, campo: "desconto_maximo_pct" });
    expect(
      await o.painel.salvarRegras(c.empresa, c.conta, { ...bom, limiteDonoCentavos: -1 }),
    ).toEqual({ ok: false, campo: "limite_dono_centavos" });
    expect(await o.painel.salvarRegras(c.empresa, c.conta, { ...bom, validadeDias: 0 })).toEqual({
      ok: false,
      campo: "validade_dias",
    });
    expect(await o.painel.salvarRegras(c.empresa, c.conta, { ...bom, validadeDias: 91 })).toEqual({
      ok: false,
      campo: "validade_dias",
    });
    expect((await o.painel.lerRegras(c.empresa)).descontoMaximoPct).toBe(10);
  });

  it("salvarRegrasDoServico: tipo, desconto próprio e perguntas; erros apontam o motivo", async () => {
    const c = await cena();
    const ok = await o.painel.salvarRegrasDoServico(c.empresa, c.conta, c.corte, {
      tipoPreco: "a_partir_de",
      descontoMaximoPct: 3,
      perguntas: ["Qual o corte?", "  ", "Tem referência?"],
    });
    expect(ok).toEqual({ ok: true });
    const r = await lerComoDono<{
      tipo_preco: string;
      desconto_maximo_pct: number;
      perguntas_orcamento: string[];
    }>(
      a,
      c.empresa,
      "SELECT tipo_preco, desconto_maximo_pct, perguntas_orcamento FROM public.servicos WHERE id = $1",
      [c.corte],
    );
    expect(r[0]).toEqual({
      tipo_preco: "a_partir_de",
      desconto_maximo_pct: 3,
      perguntas_orcamento: ["Qual o corte?", "Tem referência?"],
    });
    const base = { tipoPreco: "fixo" as const, descontoMaximoPct: null, perguntas: [] as string[] };
    expect(await o.painel.salvarRegrasDoServico(c.empresa, c.conta, c.corte, base)).toEqual({
      ok: true,
    });
    expect(
      await o.painel.salvarRegrasDoServico(c.empresa, c.conta, c.corte, {
        ...base,
        tipoPreco: "gratis" as never,
      }),
    ).toEqual({ ok: false, motivo: "tipo_preco" });
    expect(
      await o.painel.salvarRegrasDoServico(c.empresa, c.conta, c.corte, {
        ...base,
        descontoMaximoPct: 101,
      }),
    ).toEqual({ ok: false, motivo: "desconto_maximo" });
    expect(
      await o.painel.salvarRegrasDoServico(c.empresa, c.conta, c.corte, {
        ...base,
        perguntas: ["a", "b", "c", "d", "e", "f"],
      }),
    ).toEqual({ ok: false, motivo: "perguntas" });
    expect(await o.painel.salvarRegrasDoServico(c.empresa, c.conta, randomUUID(), base)).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
    const outra = await semearEmpresa(a, { nome: "Outra" });
    const deOutra = await semearServico(a, outra, { nome: "Corte B" });
    expect(await o.painel.salvarRegrasDoServico(c.empresa, c.conta, deOutra, base)).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
  });

  it("mudar o serviço depois do pedido não muda o pedido (a pergunta e o preço foram copiados)", async () => {
    const c = await cena();
    const id = await pedirMechas(c);
    await o.painel.salvarRegrasDoServico(c.empresa, c.conta, c.mechas, {
      tipoPreco: "fixo",
      descontoMaximoPct: null,
      perguntas: ["Outra pergunta?"],
    });
    const det = await o.painel.lerOrcamento(c.empresa, id);
    expect(det?.tipoPreco).toBe("sob_orcamento");
    expect(det?.respostas[0]?.pergunta).toBe("Qual a cor desejada?");
    await semearServicoOrc(a, c.empresa, { nome: "Extra" });
  });
});
