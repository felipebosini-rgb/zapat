import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ErroSecretaria } from "../src/db/secretaria-conversas.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  fecharAmbiente,
  limparTudo,
} from "./ajudantes/agenda.ts";
import {
  abrirConversa,
  envelhecerVez,
  guardarVez,
  MODELO_HAIKU,
  mundoSecretaria,
  type Secretaria,
  secretariaDe,
  telefoneTeste,
} from "./ajudantes/secretaria.ts";

/** As três funções de banco que o PR B acrescentou, com os casos de borda de cada uma. */

let a: Ambiente;
let s: Secretaria;

beforeAll(async () => {
  a = await abrirAmbiente(4);
  s = secretariaDe(a);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const CHAMADA = {
  modelo: MODELO_HAIKU,
  esforco: "medium",
  motivo: "padrao",
  motivoSubida: null,
  uso: { entrada: 1000, saida: 200, cacheLeitura: 0, cacheEscrita5m: 0, cacheEscrita1h: 0 },
  custoNanoUsd: 100_000n,
  cambioCentavosPorDolar: 550,
  stopReason: "end_turn",
  erro: null,
  duracaoMs: 800,
} as const;

async function conversaComVez(o: { telefone?: string } = {}) {
  const m = await mundoSecretaria(a);
  const c = await abrirConversa(s, m.empresa, { telefone: o.telefone ?? telefoneTeste(1) });
  const vez = await s.conversas.pegarVez(m.empresa, c.id);
  if (vez === null) {
    throw new Error("sem a vez");
  }
  guardarVez(vez);
  return { m, c, vez };
}

describe("seqsDasMensagens: a ordem das mensagens, sem texto", () => {
  it("devolve seq, autor e instante, na ordem, sem decifrar nada", async () => {
    const { m, c, vez } = await conversaComVez();
    await s.conversas.gravarMensagemCliente(m.empresa, c.id, "primeira do cliente");
    await s.conversas.gravarMensagemSecretaria(vez, "resposta da secretária");
    await s.conversas.gravarMensagemCliente(m.empresa, c.id, "segunda do cliente");
    const estrutura = await s.conversas.seqsDasMensagens(m.empresa, c.id);
    expect(estrutura.map((e) => [e.seq, e.autor])).toEqual([
      [1, "cliente"],
      [2, "secretaria"],
      [3, "cliente"],
    ]);
    expect(estrutura.every((e) => e.criadaEm instanceof Date)).toBe(true);
    expect(estrutura[1]?.criadaEm.getTime()).toBeGreaterThanOrEqual(
      estrutura[0]?.criadaEm.getTime() ?? 0,
    );
    // Só estrutura: nenhum campo de texto.
    expect(JSON.stringify(estrutura)).not.toContain('cliente":"primeira');
    expect(Object.keys(estrutura[0] ?? {}).sort()).toEqual(["autor", "criadaEm", "seq"]);
  });

  it("conversa de outra empresa ou inexistente: lista vazia", async () => {
    const { m, c, vez } = await conversaComVez();
    await s.conversas.gravarMensagemSecretaria(vez, "oi");
    const outra = await mundoSecretaria(a, { nome: "Outra" });
    expect(await s.conversas.seqsDasMensagens(outra.empresa, c.id)).toEqual([]);
    expect(
      await s.conversas.seqsDasMensagens(m.empresa, "019a0000-0000-7000-8000-000000000000"),
    ).toEqual([]);
  });
});

describe("registrarChamadaTardia: o custo de uma chamada que terminou depois da vez", () => {
  it("soma o custo mesmo depois de a vez vencer, onde registrarChamada recusa", async () => {
    const { m, c, vez } = await conversaComVez();
    await envelhecerVez(a, m.empresa, c.id, 5);
    const outro = await s.conversas.pegarVez(m.empresa, c.id);
    expect(outro).not.toBeNull();
    await expect(s.conversas.registrarChamada(vez, CHAMADA)).rejects.toMatchObject({
      codigo: "vez_perdida",
    });
    const t = await s.conversas.registrarChamadaTardia(vez, CHAMADA);
    expect(t).toEqual({
      custoNanoUsd: 100_000n,
      custoMicrocentavos: 55_000n,
      alertaCruzado: false,
    });
    const custo = await s.conversas.custoDaConversa(m.empresa, c.id);
    expect(custo?.chamadas).toHaveLength(1);
    expect(custo?.custoMicrocentavos).toBe(55_000n);
  });

  it("não marca alerta e grava só números (nenhum texto de conversa)", async () => {
    const { m, c, vez } = await conversaComVez();
    await s.conversas.registrarChamadaTardia(vez, { ...CHAMADA, custoNanoUsd: 900_000_000n });
    const conversa = await s.conversas.lerConversa(m.empresa, c.id);
    expect(conversa?.alertaCustoEm).toBeNull();
    expect(conversa?.custoNanoUsd).toBe(900_000_000n);
  });

  it("conversa de outra empresa não recebe custo", async () => {
    const { c, vez } = await conversaComVez();
    const outra = await mundoSecretaria(a, { nome: "Outra" });
    await expect(
      s.conversas.registrarChamadaTardia({ ...vez, empresaId: outra.empresa }, CHAMADA),
    ).rejects.toBeInstanceOf(ErroSecretaria);
    const custo = await s.conversas.custoDaConversa(vez.empresaId, c.id);
    expect(custo?.chamadas).toEqual([]);
  });

  it("dado inválido (câmbio zero) é recusado", async () => {
    const { vez } = await conversaComVez();
    await expect(
      s.conversas.registrarChamadaTardia(vez, { ...CHAMADA, cambioCentavosPorDolar: 0 }),
    ).rejects.toBeInstanceOf(ErroSecretaria);
  });
});

describe("lerDadosDaEmpresa: o que o prompt precisa saber da empresa", () => {
  it("nome, endereço, fuso, antecedência, ativa e a hora local calculada no banco", async () => {
    const m = await mundoSecretaria(a, { nome: "Salão da Ju", antecedenciaMin: 120 });
    const antes = Date.now();
    const d = await s.config.lerDadosDaEmpresa(m.empresa);
    expect(d).toMatchObject({
      nome: "Salão da Ju",
      fusoHorario: "America/Sao_Paulo",
      antecedenciaMin: 120,
      ativa: true,
    });
    expect(d?.agoraLocal.data).toMatch(/^\d{2}\/\d{2}\/\d{4}$/u);
    expect(d?.agoraLocal.hora).toMatch(/^\d{2}:\d{2}$/u);
    expect(d?.agoraLocal.diaDaSemana).toBeGreaterThanOrEqual(0);
    expect(d?.agoraLocal.diaDaSemana).toBeLessThanOrEqual(6);
    // Confere com o relógio de São Paulo (UTC-3), tolerando a virada do minuto.
    const esperado = (t: number) => {
      const l = new Date(t - 3 * 3_600_000);
      const dois = (n: number) => String(n).padStart(2, "0");
      return {
        data: `${dois(l.getUTCDate())}/${dois(l.getUTCMonth() + 1)}/${l.getUTCFullYear()}`,
        hora: `${dois(l.getUTCHours())}:${dois(l.getUTCMinutes())}`,
        dow: l.getUTCDay(),
      };
    };
    const candidatos = [esperado(antes), esperado(Date.now()), esperado(antes + 60_000)];
    expect(
      candidatos.some((c) => c.data === d?.agoraLocal.data && c.hora === d?.agoraLocal.hora),
    ).toBe(true);
    expect(candidatos.some((c) => c.dow === d?.agoraLocal.diaDaSemana)).toBe(true);
  });

  it("empresa inexistente: nulo; empresa de outro fuso usa o fuso dela", async () => {
    expect(
      await s.config.lerDadosDaEmpresa("019a0000-0000-7000-8000-000000000000" as never),
    ).toBeNull();
    const m = await mundoSecretaria(a, { nome: "Manaus", fuso: "America/Manaus" });
    const d = await s.config.lerDadosDaEmpresa(m.empresa);
    expect(d?.fusoHorario).toBe("America/Manaus");
    const manaus = new Date(Date.now() - 4 * 3_600_000);
    const dia = String(manaus.getUTCDate()).padStart(2, "0");
    expect(d?.agoraLocal.data.startsWith(dia)).toBe(true);
  });

  it("empresa inativa aparece como inativa", async () => {
    const m = await mundoSecretaria(a);
    await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query("UPDATE public.empresas SET ativo = false WHERE id = $1", [m.empresa]),
    );
    expect((await s.config.lerDadosDaEmpresa(m.empresa))?.ativa).toBe(false);
  });
});
