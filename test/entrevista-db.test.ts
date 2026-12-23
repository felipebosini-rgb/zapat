import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarEntrevistaConfig, type EntrevistaConfig } from "../src/db/entrevista.ts";
import { criarSecretariaConfig } from "../src/db/secretaria-config.ts";
import { criarSecretariaLigar } from "../src/db/secretaria-ligar.ts";
import { type ContaId, parseContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  type Ambiente,
  abrirAmbiente,
  fecharAmbiente,
  limparTudo,
  semearEmpresa,
  semearProfissional,
  semearServico,
} from "./ajudantes/agenda.ts";
import { abrirConversaDono, type MundoDono, mundoDono, vezDono } from "./ajudantes/modo-dono.ts";
import { MODELO_HAIKU } from "./ajudantes/secretaria.ts";

/**
 * Entrevista guiada, funções do banco (fatia 2.1c-2 PR B, etapa 1, EN-D): cada função de
 * `db/entrevista.ts`, caso normal e degenerado, as corridas (duas em paralelo) e o custo da
 * entrevista. As funções soltas (com o pool padrão) só repetem estas; não são testadas aqui.
 */

let a: Ambiente;
let e: EntrevistaConfig;

beforeAll(async () => {
  a = await abrirAmbiente(8);
  e = criarEntrevistaConfig({ comEmpresa: a.comEmpresa });
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

/** Outra conta (para mostrar que quem iniciou fica registrado). */
async function outraConta(): Promise<ContaId> {
  const { rows } = await a.dono.query<{ id: string }>("SELECT uuidv7() AS id");
  return parseContaId(rows[0]?.id);
}

async function empresaComEntrevista(ramo: "salao" | null = "salao"): Promise<EmpresaId> {
  const empresa = await semearEmpresa(a, { nome: "Salão" });
  await e.iniciar(empresa, a.ator, ramo);
  return empresa;
}

describe("EN-D1 ler e iniciar", () => {
  it("ler sem entrevista: null", async () => {
    const empresa = await semearEmpresa(a, { nome: "Sem entrevista" });
    expect(await e.ler(empresa)).toBeNull();
  });

  it("iniciar: a entrevista nasce em andamento, sem blocos, sem ofertas, sem teto, com o ator e o ramo", async () => {
    const empresa = await semearEmpresa(a, { nome: "Salão" });
    const nova = await e.iniciar(empresa, a.ator, "salao");
    expect(nova).toMatchObject({
      ramo: "salao",
      situacao: "em_andamento",
      resolvidos: [],
      ofertasDeLigar: 0,
      tetoEm: null,
      iniciadaPor: a.ator,
    });
    expect(nova.iniciadaEm).toBeInstanceOf(Date);
    expect(await e.ler(empresa)).toEqual(nova);
  });

  it("iniciar duas vezes com ramos diferentes: devolve a que existe, sem mudar o ramo nem quem iniciou", async () => {
    const empresa = await semearEmpresa(a, { nome: "Salão" });
    const primeira = await e.iniciar(empresa, a.ator, "salao");
    const outro = await outraConta();
    const segunda = await e.iniciar(empresa, outro, "barbearia");
    expect(segunda).toEqual(primeira);
    expect(segunda.ramo).toBe("salao");
    expect(segunda.iniciadaPor).toBe(a.ator);
  });

  it("iniciar com ramo nulo: o ramo fica nulo", async () => {
    const empresa = await semearEmpresa(a, { nome: "Sem ramo" });
    expect((await e.iniciar(empresa, a.ator, null)).ramo).toBeNull();
  });
});

describe("EN-D2 escolherRamo", () => {
  it("sem entrevista: false, e nada é criado", async () => {
    const empresa = await semearEmpresa(a, { nome: "Sem entrevista" });
    expect(await e.escolherRamo(empresa, a.ator, "oficina")).toBe(false);
    expect(await e.ler(empresa)).toBeNull();
  });

  it("com entrevista: true e o ramo muda; o mesmo ramo de novo também é true", async () => {
    const empresa = await empresaComEntrevista("salao");
    expect(await e.escolherRamo(empresa, a.ator, "oficina")).toBe(true);
    expect((await e.ler(empresa))?.ramo).toBe("oficina");
    expect(await e.escolherRamo(empresa, a.ator, "oficina")).toBe(true);
  });
});

describe("EN-D3 resolver", () => {
  it("sem entrevista: false", async () => {
    const empresa = await semearEmpresa(a, { nome: "Sem entrevista" });
    expect(await e.resolver(empresa, a.ator, "contato")).toBe(false);
  });

  it("resolve uma vez; de novo, true sem duplicar", async () => {
    const empresa = await empresaComEntrevista();
    expect(await e.resolver(empresa, a.ator, "contato")).toBe(true);
    expect(await e.resolver(empresa, a.ator, "contato")).toBe(true);
    expect((await e.ler(empresa))?.resolvidos).toEqual(["contato"]);
  });

  it("duas em paralelo com o mesmo bloco: as duas true, uma só gravação", async () => {
    const empresa = await empresaComEntrevista();
    const [x, y] = await Promise.all([
      e.resolver(empresa, a.ator, "politicas"),
      e.resolver(empresa, a.ator, "politicas"),
    ]);
    expect([x, y]).toEqual([true, true]);
    expect((await e.ler(empresa))?.resolvidos).toEqual(["politicas"]);
  });

  it("os quatro opcionais em qualquer ordem ficam todos resolvidos", async () => {
    const empresa = await empresaComEntrevista();
    for (const bloco of ["perguntas", "contato", "descontos", "politicas"] as const) {
      expect(await e.resolver(empresa, a.ator, bloco)).toBe(true);
    }
    expect([...((await e.ler(empresa))?.resolvidos ?? [])].sort()).toEqual([
      "contato",
      "descontos",
      "perguntas",
      "politicas",
    ]);
  });
});

describe("EN-D4 marcarOferta", () => {
  it("sem entrevista: false", async () => {
    const empresa = await semearEmpresa(a, { nome: "Sem entrevista" });
    expect(await e.marcarOferta(empresa, a.ator, 0)).toBe(false);
  });

  it("de 0 para 1 e de 1 para 2; a contagem tem de bater com deQuantas", async () => {
    const empresa = await empresaComEntrevista();
    expect(await e.marcarOferta(empresa, a.ator, 0)).toBe(true);
    expect((await e.ler(empresa))?.ofertasDeLigar).toBe(1);
    expect(await e.marcarOferta(empresa, a.ator, 0)).toBe(false);
    expect(await e.marcarOferta(empresa, a.ator, 1)).toBe(true);
    expect((await e.ler(empresa))?.ofertasDeLigar).toBe(2);
    expect(await e.marcarOferta(empresa, a.ator, 1)).toBe(false);
    expect(await e.marcarOferta(empresa, a.ator, 0)).toBe(false);
    expect((await e.ler(empresa))?.ofertasDeLigar).toBe(2);
  });

  it("deQuantas 1 com zero ofertas: false", async () => {
    const empresa = await empresaComEntrevista();
    expect(await e.marcarOferta(empresa, a.ator, 1)).toBe(false);
    expect((await e.ler(empresa))?.ofertasDeLigar).toBe(0);
  });

  it("dois toques em paralelo com deQuantas 0: uma true e uma false, soma 1", async () => {
    const empresa = await empresaComEntrevista();
    const resultados = await Promise.all([
      e.marcarOferta(empresa, a.ator, 0),
      e.marcarOferta(empresa, a.ator, 0),
    ]);
    expect(resultados.filter((r) => r).length).toBe(1);
    expect((await e.ler(empresa))?.ofertasDeLigar).toBe(1);
  });
});

describe("EN-D5 marcarTeto", () => {
  it("sem entrevista: false", async () => {
    const empresa = await semearEmpresa(a, { nome: "Sem entrevista" });
    expect(await e.marcarTeto(empresa, a.ator)).toBe(false);
  });

  it("grava uma vez; a segunda é false e não muda o primeiro horário", async () => {
    const empresa = await empresaComEntrevista();
    expect(await e.marcarTeto(empresa, a.ator)).toBe(true);
    const primeiro = (await e.ler(empresa))?.tetoEm;
    expect(primeiro).toBeInstanceOf(Date);
    expect(await e.marcarTeto(empresa, a.ator)).toBe(false);
    expect((await e.ler(empresa))?.tetoEm?.getTime()).toBe(primeiro?.getTime());
  });
});

describe("EN-D6 concluir", () => {
  it("sem entrevista: false; em andamento: true, uma vez só", async () => {
    const semEntrevista = await semearEmpresa(a, { nome: "Sem entrevista" });
    expect(await e.concluir(semEntrevista, a.ator)).toBe(false);

    const empresa = await empresaComEntrevista();
    expect(await e.concluir(empresa, a.ator)).toBe(true);
    expect((await e.ler(empresa))?.situacao).toBe("concluida");
    expect(await e.concluir(empresa, a.ator)).toBe(false);
  });
});

describe("EN-D7 lerFoto", () => {
  it("empresa sem nada: nenhuma condição do mínimo, desligada, sem primeira ligação", async () => {
    const empresa = await semearEmpresa(a, { nome: "Vazia", semana: {} });
    expect(await e.lerFoto(empresa)).toEqual({
      minimo: { nome: false, servico: false, horario: false, profissional: false },
      ligada: false,
      primeiraLigacaoEm: null,
    });
  });

  it("com o mínimo completo: as quatro condições e, depois de ligar, a primeira ligação", async () => {
    const empresa = await semearEmpresa(a, { nome: "Completa" });
    const servico = await semearServico(a, empresa);
    await semearProfissional(a, empresa, { servicos: [servico] });
    await criarSecretariaConfig({ comEmpresa: a.comEmpresa }).salvarConfigSecretaria(
      empresa,
      a.ator,
      {
        nomeAtendente: "Ana",
        tom: "informal",
        informarPrecos: true,
        informacoesNegocio: null,
      },
    );
    const minimo = { nome: true, servico: true, horario: true, profissional: true };
    expect(await e.lerFoto(empresa)).toMatchObject({
      minimo,
      ligada: false,
      primeiraLigacaoEm: null,
    });

    await criarSecretariaLigar({ comEmpresa: a.comEmpresa }).ligar(empresa, a.ator);
    const depois = await e.lerFoto(empresa);
    expect(depois.ligada).toBe(true);
    expect(depois.primeiraLigacaoEm).toBeInstanceOf(Date);
  });
});

/** Um mundo com uma conversa e uma vez do dono, para registrar chamadas. */
async function chamadasDeTeste(): Promise<{
  mundo: MundoDono;
  registrar: (nano: bigint, entrevista?: boolean) => Promise<bigint>;
}> {
  const mundo = await mundoDono(a, { nome: "Salão A" });
  const conversa = await abrirConversaDono(mundo);
  const vez = await vezDono(mundo, conversa);
  const registrar = async (nano: bigint, entrevista?: boolean): Promise<bigint> => {
    const totais = await mundo.m.conversas.registrarChamada(vez, {
      modelo: MODELO_HAIKU,
      esforco: "low",
      motivo: "padrao",
      motivoSubida: null,
      uso: { entrada: 1000, saida: 200, cacheLeitura: 0, cacheEscrita5m: 0, cacheEscrita1h: 0 },
      custoNanoUsd: nano,
      cambioCentavosPorDolar: 550,
      stopReason: "end_turn",
      erro: null,
      duracaoMs: 800,
      ...(entrevista === undefined ? {} : { entrevista }),
    });
    return totais.custoMicrocentavos;
  };
  return { mundo, registrar };
}

describe("EN-D8 custoDaEntrevista (câmbio 550, em microcentavos)", () => {
  it("sem chamadas: 0n", async () => {
    const mundo = await mundoDono(a, { nome: "Sem chamadas" });
    expect(await e.custoDaEntrevista(mundo.empresa)).toBe(0n);
  });

  it("nano 1.000.000 e 1.234.567 com entrevista: 1229012n; a chamada sem a marca não entra", async () => {
    const { mundo, registrar } = await chamadasDeTeste();
    await registrar(1_000_000n, true);
    await registrar(1_234_567n, true);
    await registrar(9_000_000_000n, false);
    await registrar(9_000_000_000n);
    expect(await e.custoDaEntrevista(mundo.empresa)).toBe(1229012n);
  });

  it("nano 9.000.000.000.000.001 e ...003 (acima do inteiro seguro): 9900000000000003n", async () => {
    const { mundo, registrar } = await chamadasDeTeste();
    await registrar(9_000_000_000_000_001n, true);
    await registrar(9_000_000_000_000_003n, true);
    expect(await e.custoDaEntrevista(mundo.empresa)).toBe(9900000000000003n);
  });

  it("o custo da conversa continua somando tudo, com e sem a marca", async () => {
    const { registrar } = await chamadasDeTeste();
    await registrar(1_000_000n, true);
    const total = await registrar(1_000_000n);
    expect(total).toBe(1100000n);
  });

  it("a chamada da empresa B não entra no custo da A", async () => {
    const A = await chamadasDeTeste();
    const B = await chamadasDeTeste();
    await A.registrar(1_000_000n, true);
    await B.registrar(1_000_000n, true);
    expect(await e.custoDaEntrevista(A.mundo.empresa)).toBe(550000n);
    expect(await e.custoDaEntrevista(B.mundo.empresa)).toBe(550000n);
  });
});

describe("EN-D9 uma empresa não mexe na entrevista da outra", () => {
  it("mudar a B (ramo, bloco, situação) deixa a A como estava", async () => {
    const A = await empresaComEntrevista("salao");
    const B = await empresaComEntrevista(null);
    expect(await e.escolherRamo(B, a.ator, "oficina")).toBe(true);
    expect(await e.resolver(B, a.ator, "contato")).toBe(true);
    expect(await e.concluir(B, a.ator)).toBe(true);
    const linhaA = await e.ler(A);
    expect(linhaA?.ramo).toBe("salao");
    expect(linhaA?.resolvidos).toEqual([]);
    expect(linhaA?.situacao).toBe("em_andamento");
    expect((await e.ler(B))?.ramo).toBe("oficina");
  });
});
