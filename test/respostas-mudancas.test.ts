import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarMudancasConfig } from "../src/db/mudancas-config.ts";
import { ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  descreverItens,
  type ItemMudanca,
  inverterItens,
  lerItens,
  mexeEmDinheiro,
  type TipoMudanca,
  tipoAceitaItens,
} from "../src/dominio/mudancas.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  fecharAmbiente,
  limparTudo,
} from "./ajudantes/agenda.ts";
import { mundoDono } from "./ajudantes/modo-dono.ts";
import { avisosDe } from "./ajudantes/mudancas.ts";
import {
  aplicarRespostas,
  contarComoDono,
  lerResposta,
  semearResposta,
  tamanhoNoBanco,
} from "./ajudantes/respostas.ts";

/**
 * As respostas guardadas nas mudanças (PR A, etapa 1): a forma dos itens (`lerItens`,
 * `tipoAceitaItens`, `inverterItens`, `descreverItens`), e aplicar e desfazer pelo `mudancas-config`:
 * criar, trocar, desativar e reativar, as recusas (`ja_alterado`, `nao_encontrado`) e o teto de 4.000
 * letras (`lista_cheia`), também no desfazer.
 */

const ID1 = "00000000-0000-4000-8000-000000000001";
const ID2 = "00000000-0000-4000-8000-000000000002";

const criar = (nome: string, depois: { pergunta: string; texto: string }, id = ID1): unknown => ({
  alvo: "resposta",
  id,
  nome,
  antes: null,
  depois,
});
const trocar = (
  nome: string,
  antes: { pergunta: string; texto: string },
  depois: { pergunta: string; texto: string },
  id = ID1,
): unknown => ({ alvo: "resposta", id, nome, antes, depois });
const ativa = (nome: string, antes: boolean, depois: boolean, id = ID1): unknown => ({
  alvo: "resposta",
  id,
  nome,
  antes: { ativa: antes },
  depois: { ativa: depois },
});

const BASE = { pergunta: "Tem estacionamento?", texto: "Sim, na rua de trás." };

describe("RS-M1 lerItens: a forma de cada item de resposta", () => {
  it("criar: o nome é a pergunta nova, e a resposta confere", () => {
    expect(lerItens([criar(BASE.pergunta, BASE)])).toEqual([criar(BASE.pergunta, BASE)]);
  });

  it("criar com nome diferente da pergunta: recusa", () => {
    expect(lerItens([criar("Outra?", BASE)])).toBeNull();
  });

  it("criar com campo a mais: recusa", () => {
    expect(lerItens([{ ...(criar(BASE.pergunta, BASE) as object), extra: 1 }])).toBeNull();
    expect(
      lerItens([
        {
          alvo: "resposta",
          id: ID1,
          nome: BASE.pergunta,
          antes: null,
          depois: { ...BASE, ativa: true },
        },
      ]),
    ).toBeNull();
  });

  it("trocar só o texto: aceita; trocar sem nada mudar: recusa", () => {
    const depois = { ...BASE, texto: "Sim, na frente." };
    expect(lerItens([trocar(BASE.pergunta, BASE, depois)])).not.toBeNull();
    expect(lerItens([trocar(BASE.pergunta, BASE, BASE)])).toBeNull();
  });

  it("trocar a pergunta: o nome tem de ser a pergunta antes ou a depois", () => {
    const depois = { ...BASE, pergunta: "Tem vaga?" };
    expect(lerItens([trocar("Tem vaga?", BASE, depois)])).not.toBeNull();
    expect(lerItens([trocar(BASE.pergunta, BASE, depois)])).not.toBeNull();
    expect(lerItens([trocar("Outra?", BASE, depois)])).toBeNull();
  });

  it("ativa: os lados têm de ser diferentes; lados iguais e campo a mais recusam", () => {
    expect(lerItens([ativa(BASE.pergunta, true, false)])).not.toBeNull();
    expect(lerItens([ativa(BASE.pergunta, true, true)])).toBeNull();
    expect(
      lerItens([
        {
          alvo: "resposta",
          id: ID1,
          nome: BASE.pergunta,
          antes: { ativa: true, x: 1 },
          depois: { ativa: false },
        },
      ]),
    ).toBeNull();
  });

  it.each([
    ["id que não é uuid", { id: "abc" }],
    ["texto de 601 letras", { depois: { pergunta: BASE.pergunta, texto: "t".repeat(601) } }],
    ["pergunta vazia", { nome: "", depois: { pergunta: "", texto: "ok" } }],
    [
      "pergunta com quebra de linha",
      { nome: "Tem\nvaga?", depois: { pergunta: "Tem\nvaga?", texto: "ok" } },
    ],
  ])("recusa %s", (_rotulo, troca) => {
    const base = criar(BASE.pergunta, BASE) as Record<string, unknown>;
    expect(lerItens([{ ...base, ...troca }])).toBeNull();
  });

  it("a mesma resposta duas vezes na lista: recusa (chave repetida)", () => {
    expect(lerItens([criar(BASE.pergunta, BASE), criar(BASE.pergunta, BASE)])).toBeNull();
  });
});

describe("RS-M2 tipoAceitaItens: guardar_resposta e mudar_resposta", () => {
  const criarItem = criar(BASE.pergunta, BASE) as ItemMudanca;
  const trocarItem = trocar(BASE.pergunta, BASE, { ...BASE, texto: "Outro." }) as ItemMudanca;
  const ativaItem = ativa(BASE.pergunta, true, false) as ItemMudanca;

  it.each([
    ["guardar_resposta", [criarItem], true],
    ["guardar_resposta", [trocarItem], true],
    ["guardar_resposta", [ativaItem], false],
    ["guardar_resposta", [criarItem, trocarItem], false],
    ["mudar_resposta", [trocarItem], true],
    ["mudar_resposta", [ativaItem], true],
    ["mudar_resposta", [criarItem], false],
    ["mudar_resposta", [criarItem, criarItem], false],
  ] as const)("%s com %j -> %s", (tipo, itens, esperado) => {
    expect(tipoAceitaItens(tipo as TipoMudanca, itens)).toBe(esperado);
  });

  it("um item de outro alvo não combina com o tipo de resposta", () => {
    const servico = {
      alvo: "servico",
      id: ID2,
      nome: "Corte",
      antes: { precoCentavos: 5000 },
      depois: { precoCentavos: 5500 },
    } as ItemMudanca;
    expect(tipoAceitaItens("guardar_resposta", [servico])).toBe(false);
    expect(tipoAceitaItens("mudar_resposta", [servico])).toBe(false);
  });
});

describe("RS-M3 inverterItens: criar vira desativar (nunca apaga)", () => {
  it("criar inverte para ativa true -> false, com o mesmo id e nome", () => {
    expect(inverterItens([criar(BASE.pergunta, BASE) as ItemMudanca])).toEqual([
      {
        alvo: "resposta",
        id: ID1,
        nome: BASE.pergunta,
        antes: { ativa: true },
        depois: { ativa: false },
      },
    ]);
  });

  it("trocar inverte antes e depois; ativa inverte a situação", () => {
    const depois = { ...BASE, texto: "Outro." };
    expect(inverterItens([trocar(BASE.pergunta, BASE, depois) as ItemMudanca])).toEqual([
      trocar(BASE.pergunta, depois, BASE) as ItemMudanca,
    ]);
    expect(inverterItens([ativa(BASE.pergunta, true, false) as ItemMudanca])).toEqual([
      ativa(BASE.pergunta, false, true) as ItemMudanca,
    ]);
  });
});

describe("RS-M4 descreverItens e dinheiro", () => {
  it("criar: 'Resposta nova', 'não existia' e o texto", () => {
    expect(descreverItens([criar(BASE.pergunta, BASE) as ItemMudanca])).toEqual([
      { rotulo: `Resposta nova: ${BASE.pergunta}`, antes: "não existia", depois: BASE.texto },
    ]);
  });

  it("trocar a pergunta e o texto: duas linhas; só o texto: uma", () => {
    const os2 = { pergunta: "Tem vaga?", texto: "Sim." };
    expect(descreverItens([trocar(BASE.pergunta, BASE, os2) as ItemMudanca])).toEqual([
      { rotulo: "Pergunta guardada", antes: BASE.pergunta, depois: "Tem vaga?" },
      { rotulo: 'Resposta para "Tem vaga?"', antes: BASE.texto, depois: "Sim." },
    ]);
    expect(
      descreverItens([trocar(BASE.pergunta, BASE, { ...BASE, texto: "Outro." }) as ItemMudanca]),
    ).toEqual([
      { rotulo: `Resposta para "${BASE.pergunta}"`, antes: BASE.texto, depois: "Outro." },
    ]);
  });

  it("ativa: 'Resposta para ...: situação', ativa ou desativada", () => {
    expect(descreverItens([ativa(BASE.pergunta, true, false) as ItemMudanca])).toEqual([
      {
        rotulo: `Resposta para "${BASE.pergunta}": situação`,
        antes: "ativa",
        depois: "desativada",
      },
    ]);
  });

  it("resposta não mexe em dinheiro", () => {
    expect(mexeEmDinheiro([criar(BASE.pergunta, BASE) as ItemMudanca])).toBe(false);
    expect(mexeEmDinheiro([ativa(BASE.pergunta, true, false) as ItemMudanca])).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// Aplicar e desfazer pelo banco
// ---------------------------------------------------------------------------------------------

let a: Ambiente;

beforeAll(async () => {
  a = await abrirAmbiente(8);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

function mudancas() {
  return criarMudancasConfig({ comEmpresa: a.comEmpresa });
}

/** Quantas linhas de auditoria a tabela `respostas_guardadas` tem na empresa. */
async function auditoriasDeRespostas(empresa: EmpresaId): Promise<number> {
  return contarComoDono(
    a,
    empresa,
    "SELECT count(*)::int AS n FROM public.auditoria WHERE tabela = 'respostas_guardadas'",
  );
}

/** Uma resposta de tamanho `p` e `t` letras, sem conflito de nome (para encher a lista). */
function enchimento(n: number, p: number, t: number): { pergunta: string; texto: string } {
  return { pergunta: `${"p".repeat(p - String(n).length)}${n}`, texto: "t".repeat(t) };
}

describe("RS-M5 criar, trocar, desativar e desfazer pelo banco", () => {
  it("criar: grava; uma linha de auditoria; nenhum e-mail; o desfazer desativa e não apaga", async () => {
    const w = await mundoDono(a);
    const id = randomUUID();
    const antes = await auditoriasDeRespostas(w.empresa);
    const r = await aplicarRespostas(a, {
      empresa: w.empresa,
      conta: w.conta,
      tipo: "guardar_resposta",
      itens: [criar(BASE.pergunta, BASE, id) as ItemMudanca],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) {
      return;
    }
    expect(await lerResposta(a, w.empresa, id)).toMatchObject({
      pergunta: BASE.pergunta,
      texto: BASE.texto,
      ativa: true,
      alterada_por: null,
    });
    expect(await auditoriasDeRespostas(w.empresa)).toBe(antes + 1);
    expect(await avisosDe(a, w.empresa)).toEqual([]);
    const detalhe = await mudancas().ler(w.empresa, r.mudancaId);
    expect(detalhe?.linhas).toEqual([
      { rotulo: `Resposta nova: ${BASE.pergunta}`, antes: "não existia", depois: BASE.texto },
    ]);

    const d = await mudancas().desfazer(w.empresa, w.conta, r.mudancaId);
    expect(d.ok).toBe(true);
    expect(await lerResposta(a, w.empresa, id)).toMatchObject({ ativa: false, texto: BASE.texto });
  });

  it.each([
    ["só o texto", { pergunta: "Tem estacionamento?", texto: "Sim, na frente." }],
    ["só a pergunta", { pergunta: "Tem vaga?", texto: "Sim, na rua de trás." }],
    ["a pergunta e o texto", { pergunta: "Tem vaga?", texto: "Sim, na frente." }],
  ])("trocar %s grava e o desfazer volta ao antes", async (_rotulo, depois) => {
    const w = await mundoDono(a);
    const id = await semearResposta(a, w.empresa, w.conta, { ...BASE });
    const nome = depois.pergunta === BASE.pergunta ? BASE.pergunta : depois.pergunta;
    const r = await aplicarRespostas(a, {
      empresa: w.empresa,
      conta: w.conta,
      tipo: "mudar_resposta",
      itens: [trocar(nome, BASE, depois, id) as ItemMudanca],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) {
      return;
    }
    expect(await lerResposta(a, w.empresa, id)).toMatchObject({ ...depois, ativa: true });
    expect((await lerResposta(a, w.empresa, id))?.alterada_por).toBe(w.conta);

    const d = await mudancas().desfazer(w.empresa, w.conta, r.mudancaId);
    expect(d.ok).toBe(true);
    expect(await lerResposta(a, w.empresa, id)).toMatchObject({ ...BASE, ativa: true });
  });

  it("desativar grava; o desfazer reativa", async () => {
    const w = await mundoDono(a);
    const id = await semearResposta(a, w.empresa, w.conta, { ...BASE });
    const r = await aplicarRespostas(a, {
      empresa: w.empresa,
      conta: w.conta,
      tipo: "mudar_resposta",
      itens: [ativa(BASE.pergunta, true, false, id) as ItemMudanca],
    });
    expect(r.ok).toBe(true);
    expect(await lerResposta(a, w.empresa, id)).toMatchObject({
      ativa: false,
      alterada_por: w.conta,
    });
    if (!r.ok) {
      return;
    }
    const d = await mudancas().desfazer(w.empresa, w.conta, r.mudancaId);
    expect(d.ok).toBe(true);
    expect((await lerResposta(a, w.empresa, id))?.ativa).toBe(true);
  });
});

describe("RS-M5b desfazer depois de outra mudança: ja_alterado mostra o que está gravado agora", () => {
  it("a troca que outra mudança já alterou não se desfaz: ja_alterado, com o texto atual", async () => {
    const w = await mundoDono(a);
    const id = await semearResposta(a, w.empresa, w.conta, { ...BASE });
    const primeira = await aplicarRespostas(a, {
      empresa: w.empresa,
      conta: w.conta,
      tipo: "mudar_resposta",
      itens: [trocar(BASE.pergunta, BASE, { ...BASE, texto: "Dois." }, id) as ItemMudanca],
    });
    expect(primeira.ok).toBe(true);
    if (!primeira.ok) {
      return;
    }
    const segunda = await aplicarRespostas(a, {
      empresa: w.empresa,
      conta: w.conta,
      tipo: "mudar_resposta",
      itens: [
        trocar(
          BASE.pergunta,
          { ...BASE, texto: "Dois." },
          { ...BASE, texto: "Tres." },
          id,
        ) as ItemMudanca,
      ],
    });
    expect(segunda.ok).toBe(true);

    const d = await mudancas().desfazer(w.empresa, w.conta, primeira.mudancaId);
    expect(d).toMatchObject({ ok: false, motivo: "ja_alterado" });
    if (d.ok || d.motivo !== "ja_alterado") {
      return;
    }
    expect(d.atual).toEqual([
      { rotulo: `Resposta para "${BASE.pergunta}"`, antes: "Dois.", depois: "Tres." },
    ]);
    expect(await lerResposta(a, w.empresa, id)).toMatchObject({ texto: "Tres." });
  });
});

describe("RS-M6 recusas: nada gravado", () => {
  it.each([
    [
      "trocar com o texto antigo diferente do banco",
      true,
      "mudar_resposta",
      (id: string) =>
        trocar(BASE.pergunta, { ...BASE, texto: "Outro antigo." }, { ...BASE, texto: "Novo." }, id),
      "ja_alterado",
    ],
    [
      "trocar uma resposta desativada",
      false,
      "mudar_resposta",
      (id: string) => trocar(BASE.pergunta, BASE, { ...BASE, texto: "Novo." }, id),
      "ja_alterado",
    ],
    [
      "desativar uma resposta que já está desativada",
      false,
      "mudar_resposta",
      (id: string) => ativa(BASE.pergunta, true, false, id),
      "ja_alterado",
    ],
    [
      "trocar um id que não existe",
      true,
      "mudar_resposta",
      () => trocar(BASE.pergunta, BASE, { ...BASE, texto: "Novo." }, randomUUID()),
      "nao_encontrado",
    ],
    [
      "criar com id que já existe",
      true,
      "guardar_resposta",
      (id: string) => criar(BASE.pergunta, BASE, id),
      "ja_alterado",
    ],
  ] as const)("%s -> %s", async (_rotulo, ativaNoBanco, tipo, montar, motivo) => {
    const w = await mundoDono(a);
    const id = await semearResposta(a, w.empresa, w.conta, { ...BASE, ativa: ativaNoBanco });
    const r = await aplicarRespostas(a, {
      empresa: w.empresa,
      conta: w.conta,
      tipo,
      itens: [montar(id) as ItemMudanca],
    });
    expect(r).toMatchObject({ ok: false, motivo });
    expect(await lerResposta(a, w.empresa, id)).toMatchObject({ ...BASE, ativa: ativaNoBanco });
  });
});

describe("RS-M7 o teto de 4.000 letras pelo caminho das mudanças", () => {
  it("a soma exata de 4.000 é aceita (5ª de 100 e 570 letras)", async () => {
    const w = await mundoDono(a);
    for (let i = 1; i <= 4; i += 1) {
      await semearResposta(a, w.empresa, w.conta, enchimento(i, 200, 600));
    }
    const quinta = enchimento(5, 100, 570);
    const r = await aplicarRespostas(a, {
      empresa: w.empresa,
      conta: w.conta,
      tipo: "guardar_resposta",
      itens: [criar(quinta.pergunta, quinta) as ItemMudanca],
    });
    expect(r.ok).toBe(true);
    expect(await tamanhoNoBanco(a, w.empresa)).toBe(4000);
  });

  it("a mesma, com 571 letras de texto (4.001), recusa com lista_cheia e não grava nada", async () => {
    const w = await mundoDono(a);
    for (let i = 1; i <= 4; i += 1) {
      await semearResposta(a, w.empresa, w.conta, enchimento(i, 200, 600));
    }
    const quinta = enchimento(5, 100, 571);
    const r = await aplicarRespostas(a, {
      empresa: w.empresa,
      conta: w.conta,
      tipo: "guardar_resposta",
      itens: [criar(quinta.pergunta, quinta) as ItemMudanca],
    });
    expect(r).toMatchObject({ ok: false, motivo: "lista_cheia" });
    expect(await tamanhoNoBanco(a, w.empresa)).toBe(3304);
    expect(
      await contarComoDono(
        a,
        w.empresa,
        "SELECT count(*)::int AS n FROM public.respostas_guardadas",
      ),
    ).toBe(4);
  });

  it("uma resposta desativada não conta; reativá-la estoura e vira lista_cheia", async () => {
    const w = await mundoDono(a);
    for (let i = 1; i <= 4; i += 1) {
      await semearResposta(a, w.empresa, w.conta, enchimento(i, 200, 600));
    }
    const inativa = enchimento(5, 100, 570);
    const idInativa = await semearResposta(a, w.empresa, w.conta, { ...inativa, ativa: false });
    const r = await aplicarRespostas(a, {
      empresa: w.empresa,
      conta: w.conta,
      tipo: "guardar_resposta",
      itens: [criar(enchimento(6, 100, 570).pergunta, enchimento(6, 100, 570)) as ItemMudanca],
    });
    expect(r.ok).toBe(true);
    const reativar = await aplicarRespostas(a, {
      empresa: w.empresa,
      conta: w.conta,
      tipo: "mudar_resposta",
      itens: [ativa(inativa.pergunta, false, true, idInativa) as ItemMudanca],
    });
    expect(reativar).toMatchObject({ ok: false, motivo: "lista_cheia" });
    expect((await lerResposta(a, w.empresa, idInativa))?.ativa).toBe(false);
  });

  it("desfazer uma desativação com a lista já cheia: lista_cheia, nada muda, e a mudança segue desfazível depois", async () => {
    const w = await mundoDono(a);
    const x = enchimento(9, 100, 570);
    const idX = await semearResposta(a, w.empresa, w.conta, x);
    const desativar = await aplicarRespostas(a, {
      empresa: w.empresa,
      conta: w.conta,
      tipo: "mudar_resposta",
      itens: [ativa(x.pergunta, true, false, idX) as ItemMudanca],
    });
    expect(desativar.ok).toBe(true);
    if (!desativar.ok) {
      return;
    }
    for (let i = 1; i <= 4; i += 1) {
      await semearResposta(a, w.empresa, w.conta, enchimento(i, 200, 600));
    }
    const y = enchimento(10, 100, 570);
    const criada = await aplicarRespostas(a, {
      empresa: w.empresa,
      conta: w.conta,
      tipo: "guardar_resposta",
      itens: [criar(y.pergunta, y) as ItemMudanca],
    });
    expect(criada.ok).toBe(true);
    if (!criada.ok) {
      return;
    }

    const recusado = await mudancas().desfazer(w.empresa, w.conta, desativar.mudancaId);
    expect(recusado).toEqual({ ok: false, motivo: "lista_cheia" });
    expect((await lerResposta(a, w.empresa, idX))?.ativa).toBe(false);
    expect(
      await contarComoDono(
        a,
        w.empresa,
        "SELECT count(*)::int AS n FROM public.mudancas_config WHERE origem = 'desfazer'",
      ),
    ).toBe(0);

    // Dá espaço: desativa a criada agora; o desfazer da primeira desativação passa.
    const liberar = await aplicarRespostas(a, {
      empresa: w.empresa,
      conta: w.conta,
      tipo: "mudar_resposta",
      itens: [
        ativa(y.pergunta, true, false, await idDaResposta(w.empresa, y.pergunta)) as ItemMudanca,
      ],
    });
    expect(liberar.ok).toBe(true);
    const depois = await mudancas().desfazer(w.empresa, w.conta, desativar.mudancaId);
    expect(depois.ok).toBe(true);
    expect((await lerResposta(a, w.empresa, idX))?.ativa).toBe(true);
  });
});

/** O id da resposta com esta pergunta (lido como dono; a pergunta de teste é única). */
async function idDaResposta(empresa: EmpresaId, pergunta: string): Promise<string> {
  return comoDonoAtor(a.dono, empresa, ATOR_SECRETARIA, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      "SELECT id FROM public.respostas_guardadas WHERE pergunta = $1",
      [pergunta],
    );
    return String(rows[0]?.id);
  });
}
