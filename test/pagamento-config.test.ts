import { describe, expect, it } from "vitest";
import { ConfigInvalidaError, lerConfigMercadoPago } from "../src/config.ts";

const PAINEL_TESTE = { ambiente: "teste", painelUrlBase: "https://painel.exemplo.com.br" } as const;
const PAINEL_PRODUCAO = {
  ambiente: "producao",
  painelUrlBase: "https://painel.exemplo.com.br",
} as const;

/** Valores com nomes próprios: se algum aparecer numa mensagem de erro, o teste acusa. */
const VALORES = {
  MERCADO_PAGO_CLIENT_ID: "VALOR-CLIENTE-ID-9f3a",
  MERCADO_PAGO_CLIENT_SECRET: "VALOR-CLIENTE-SEGREDO-7c1e",
  MERCADO_PAGO_SEGREDO_AVISO: "VALOR-SEGREDO-AVISO-4b2d",
  MERCADO_PAGO_AMBIENTE: "teste",
} as const;

type Nome = keyof typeof VALORES;
const NOMES = Object.keys(VALORES) as Nome[];

function sem(nome: Nome): Record<string, string> {
  const env: Record<string, string> = {};
  for (const n of NOMES) {
    if (n !== nome) {
      env[n] = VALORES[n];
    }
  }
  return env;
}

function completo(): Record<string, string> {
  return { ...VALORES };
}

/** Captura o erro e confere que a mensagem tem o nome, mas nenhum valor de segredo. */
function erroDe(fazer: () => unknown): ConfigInvalidaError {
  try {
    fazer();
  } catch (erro) {
    if (erro instanceof ConfigInvalidaError) {
      // O ambiente (teste/producao) é um nome de conta do MP, não segredo: a palavra pode aparecer na mensagem.
      const segredos = Object.entries(VALORES).filter(([n]) => n !== "MERCADO_PAGO_AMBIENTE");
      for (const [, valor] of segredos) {
        expect(erro.message).not.toContain(valor);
        expect(String(erro)).not.toContain(valor);
        expect(JSON.stringify(erro)).not.toContain(valor);
      }
      return erro;
    }
    throw erro;
  }
  throw new Error("esperava ConfigInvalidaError e nada foi lançado");
}

describe("PG56: configuração do Mercado Pago", () => {
  it("sem nenhuma variável: desligado (null), sem erro", () => {
    expect(lerConfigMercadoPago({}, PAINEL_TESTE)).toBeNull();
    expect(lerConfigMercadoPago({ MERCADO_PAGO_MODO: "" }, PAINEL_TESTE)).toBeNull();
  });

  it("completo: modo real com as quatro", () => {
    expect(lerConfigMercadoPago(completo(), PAINEL_TESTE)).toEqual({
      modo: "real",
      ambiente: "teste",
      clientId: VALORES.MERCADO_PAGO_CLIENT_ID,
      clientSecret: VALORES.MERCADO_PAGO_CLIENT_SECRET,
      segredoAviso: VALORES.MERCADO_PAGO_SEGREDO_AVISO,
    });
  });

  it("MODO=real explícito sem nenhuma das quatro: erro com os nomes", () => {
    const erro = erroDe(() => lerConfigMercadoPago({ MERCADO_PAGO_MODO: "real" }, PAINEL_TESTE));
    for (const nome of NOMES) {
      expect(erro.message).toContain(nome);
    }
  });

  it("MODO=falso: modo em memória, ignora as quatro", () => {
    expect(lerConfigMercadoPago({ MERCADO_PAGO_MODO: "falso" }, PAINEL_TESTE)).toEqual({
      modo: "falso",
      ambiente: "teste",
      segredoAviso: "segredo-do-mp-falso",
    });
    expect(
      lerConfigMercadoPago(
        { MERCADO_PAGO_MODO: "falso", ...sem("MERCADO_PAGO_AMBIENTE") },
        PAINEL_TESTE,
      ),
    ).toMatchObject({ modo: "falso" });
  });

  it("MODO=falso com o painel em produção: erro", () => {
    erroDe(() => lerConfigMercadoPago({ MERCADO_PAGO_MODO: "falso" }, PAINEL_PRODUCAO));
  });

  it("cada combinação incompleta das quatro: erro que diz o nome que falta", () => {
    for (const faltando of NOMES) {
      const erro = erroDe(() => lerConfigMercadoPago(sem(faltando), PAINEL_TESTE));
      expect(erro.message).toContain(faltando);
      for (const outro of NOMES) {
        if (outro !== faltando) {
          expect(erro.message).not.toContain(outro);
        }
      }
    }
  });

  it("só uma das quatro presente: erro que lista as três que faltam", () => {
    const erro = erroDe(() =>
      lerConfigMercadoPago(
        { MERCADO_PAGO_CLIENT_ID: VALORES.MERCADO_PAGO_CLIENT_ID },
        PAINEL_TESTE,
      ),
    );
    expect(erro.message).toContain("MERCADO_PAGO_CLIENT_SECRET");
    expect(erro.message).toContain("MERCADO_PAGO_SEGREDO_AVISO");
    expect(erro.message).toContain("MERCADO_PAGO_AMBIENTE");
    expect(erro.message).not.toContain("MERCADO_PAGO_CLIENT_ID");
  });

  it("base em http: erro, sem mostrar a URL nem os valores", () => {
    const painelHttp = {
      ambiente: "teste",
      painelUrlBase: "http://painel.exemplo.com.br",
    } as const;
    erroDe(() => lerConfigMercadoPago(completo(), painelHttp));
  });

  it("MODO desconhecido: erro com o nome da variável", () => {
    const erro = erroDe(() => lerConfigMercadoPago({ MERCADO_PAGO_MODO: "sandbox" }, PAINEL_TESTE));
    expect(erro.message).toContain("MERCADO_PAGO_MODO");
  });

  it("AMBIENTE fora de teste e producao: erro com o nome, não o valor", () => {
    const erro = erroDe(() =>
      lerConfigMercadoPago({ ...completo(), MERCADO_PAGO_AMBIENTE: "homologacao" }, PAINEL_TESTE),
    );
    expect(erro.message).toContain("MERCADO_PAGO_AMBIENTE");
    expect(erro.message).not.toContain("homologacao");
  });

  it("produção com a conta de produção: aceito", () => {
    expect(
      lerConfigMercadoPago({ ...completo(), MERCADO_PAGO_AMBIENTE: "producao" }, PAINEL_PRODUCAO),
    ).toMatchObject({ modo: "real", ambiente: "producao" });
  });

  it("conta de teste com o painel em produção: erro com a mensagem fixa, sem valores", () => {
    const erro = erroDe(() => lerConfigMercadoPago(completo(), PAINEL_PRODUCAO));
    expect(erro.message).toBe("MERCADO_PAGO_AMBIENTE=teste não vale com o painel em produção");
  });

  it("conta de produção com o painel em produção: aceito; teste com painel de homologação: aceito", () => {
    expect(
      lerConfigMercadoPago({ ...completo(), MERCADO_PAGO_AMBIENTE: "producao" }, PAINEL_PRODUCAO),
    ).toMatchObject({ modo: "real", ambiente: "producao" });
    expect(lerConfigMercadoPago(completo(), PAINEL_TESTE)).toMatchObject({
      modo: "real",
      ambiente: "teste",
    });
    expect(
      lerConfigMercadoPago(
        { ...completo(), MERCADO_PAGO_AMBIENTE: "producao" },
        { ambiente: "desenvolvimento", painelUrlBase: "https://painel.exemplo.com.br" },
      ),
    ).toMatchObject({ modo: "real", ambiente: "producao" });
  });

  it("valor só com espaços conta como ausente", () => {
    const erro = erroDe(() =>
      lerConfigMercadoPago({ ...completo(), MERCADO_PAGO_CLIENT_SECRET: "   " }, PAINEL_TESTE),
    );
    expect(erro.message).toContain("MERCADO_PAGO_CLIENT_SECRET");
  });
});
