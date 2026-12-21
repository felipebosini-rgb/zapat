import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ErroFinanceiro } from "../src/db/financeiro.ts";

/**
 * Fatia 2.5b-2, etapa 4: o aviso do financeiro no início do painel ("N atendimentos de hoje já
 * aconteceram e esperam Recebido"). O serviço de contagem é embrulhado para contar as chamadas
 * (o funcionário nunca chega a chamá-lo) e para simular uma falha.
 */
const controle = vi.hoisted(() => ({ chamadas: 0, falhar: false }));

vi.mock("../src/db/financeiro-dia.ts", async (original) => {
  const real = await original<typeof import("../src/db/financeiro-dia.ts")>();
  return {
    ...real,
    contarEsperandoRecebido: (...args: Parameters<typeof real.contarEsperandoRecebido>) => {
      controle.chamadas += 1;
      if (controle.falhar) {
        return Promise.reject(new ErroFinanceiro("erro_interno", { cause: new Error("segredo") }));
      }
      return real.contarEsperandoRecebido(...args);
    },
  };
});

import { comoDonoAtor } from "./ajudantes/agenda.ts";
import {
  type AmbienteFinanceiroWeb,
  abrirAmbienteFinanceiroWeb,
  fecharAmbienteFinanceiroWeb,
  obter,
  palavraProibidaEm,
  recomecarFinanceiroWeb,
  semearAtendimento,
  textoVisivel,
} from "./ajudantes/financeiro-web.ts";

let f: AmbienteFinanceiroWeb;

beforeAll(async () => {
  f = await abrirAmbienteFinanceiroWeb();
});
afterAll(async () => {
  await fecharAmbienteFinanceiroWeb(f);
});
beforeEach(async () => {
  await recomecarFinanceiroWeb(f);
  controle.chamadas = 0;
  controle.falhar = false;
  // A empresa funciona o dia todo, para haver atendimento que já começou a qualquer hora do teste.
  await comoDonoAtor(f.w.db.dono, f.empresaA(), f.w.db.ator, async (cx) => {
    await cx.query("DELETE FROM public.horarios_funcionamento WHERE empresa_id = $1", [
      f.empresaA(),
    ]);
    for (let dia = 0; dia <= 6; dia += 1) {
      await cx.query(
        "INSERT INTO public.horarios_funcionamento (empresa_id, dia_semana, inicio, fim) VALUES ($1, $2, '00:00', '23:59')",
        [f.empresaA(), dia],
      );
    }
  });
});

const comecou = (ini: string, fim: string) => semearAtendimento(f.w.db, f.cenario(), { ini, fim });

describe("aviso do financeiro no /painel", () => {
  it("dono vê o aviso com 2, e o link leva ao financeiro", async () => {
    await comecou("00:00", "00:10");
    await comecou("00:10", "00:20");
    const s = await f.entrarComoDono();
    const r = await obter(s, "/painel");
    expect(r.statusCode).toBe(200);
    expect(textoVisivel(r.body)).toContain(
      "2 atendimentos de hoje já aconteceram e esperam Recebido. Abrir o financeiro",
    );
    expect(r.body).toContain('href="/painel/financeiro"');
    expect(palavraProibidaEm(textoVisivel(r.body))).toBeNull();
    expect(r.body).not.toContain("<script");
    expect(r.body).not.toContain('style="');
  });

  it("com 1 usa o singular", async () => {
    await comecou("00:00", "00:10");
    const s = await f.entrarComoDono();
    expect(textoVisivel((await obter(s, "/painel")).body)).toContain(
      "1 atendimento de hoje já aconteceu e espera Recebido.",
    );
  });

  it("some com 0 e depois que o atendimento é recebido", async () => {
    const s = await f.entrarComoDono();
    expect(textoVisivel((await obter(s, "/painel")).body)).not.toContain("esperam Recebido");
    const ag = await comecou("00:00", "00:10");
    expect(textoVisivel((await obter(s, "/painel")).body)).toContain("espera Recebido");
    await f.fin.receberAtendimento(f.quem(), { agendamentoId: ag, forma: "pix" });
    expect(textoVisivel((await obter(s, "/painel")).body)).not.toContain("Recebido.");
  });

  it("funcionário nunca vê o aviso, e o serviço nem é chamado", async () => {
    await comecou("00:00", "00:10");
    const s = await f.entrarComoFuncionario();
    controle.chamadas = 0;
    const r = await obter(s, "/painel");
    expect(r.statusCode).toBe(200);
    expect(textoVisivel(r.body)).not.toContain("Recebido");
    expect(controle.chamadas).toBe(0);
  });

  it("administrador atuando vê o aviso da empresa em que atua", async () => {
    await comecou("00:00", "00:10");
    const { s } = await f.entrarComoAdmin();
    expect(textoVisivel((await obter(s, "/painel")).body)).toContain(
      "1 atendimento de hoje já aconteceu e espera Recebido.",
    );
  });

  it("falha do serviço: o painel responde 200 sem o aviso e o log leva só o tipo", async () => {
    await comecou("00:00", "00:10");
    controle.falhar = true;
    const s = await f.entrarComoDono();
    const r = await obter(s, "/painel");
    expect(r.statusCode).toBe(200);
    expect(textoVisivel(r.body)).not.toContain("Recebido");
    const linhas = f.w.servidor.logs
      .texto()
      .split("\n")
      .filter((l) => l.includes("aviso do financeiro indisponível"));
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toContain('"level":40');
    expect(linhas[0]).toContain("ErroFinanceiro");
    expect(linhas[0]).not.toContain("segredo");
  });
});
