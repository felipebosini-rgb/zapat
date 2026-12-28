import { describe, expect, it } from "vitest";
import {
  type ContaDoAviso,
  contaRecebeAgora,
  lerConteudoContaMp,
  situacaoDoProblema,
} from "../src/dominio/avisos-pagamento.ts";

/** Avisos de conta do Mercado Pago (B2a, PR C, etapa 1): conteúdo da fila e situação da conta. Puro. */

const CONEXAO = "0b6f1c2e-7a3d-4e8f-9c1a-2d3e4f5a6b7c";
const AGORA = new Date("2027-03-01T12:00:00.000Z");

const base = { conexaoId: CONEXAO, contaNumero: "222", autorNome: "Ana Dona" };

function conta(o: Partial<ContaDoAviso> = {}): ContaDoAviso {
  return {
    estado: "ligada",
    problema: null,
    expiraEm: null,
    rotulo: null,
    ...o,
  };
}

describe("lerConteudoContaMp: o que a fila devolve", () => {
  it("lê os quatro eventos como estão", () => {
    expect(lerConteudoContaMp({ evento: "ligada", ...base })).toEqual({
      evento: "ligada",
      ...base,
    });
    expect(lerConteudoContaMp({ evento: "trocada", ...base, contaAnterior: "111" })).toEqual({
      evento: "trocada",
      ...base,
      contaAnterior: "111",
    });
    expect(lerConteudoContaMp({ evento: "desligada", ...base })).toEqual({
      evento: "desligada",
      ...base,
    });
    expect(
      lerConteudoContaMp({ evento: "problema", conexaoId: CONEXAO, contaNumero: "222" }),
    ).toEqual({ evento: "problema", conexaoId: CONEXAO, contaNumero: "222" });
  });

  it("recusa (null) campo a mais, como o rótulo da conta", () => {
    expect(lerConteudoContaMp({ evento: "ligada", ...base, rotulo: "Maria" })).toBeNull();
    expect(
      lerConteudoContaMp({
        evento: "problema",
        conexaoId: CONEXAO,
        contaNumero: "222",
        autorNome: "X",
      }),
    ).toBeNull();
  });

  it("recusa (null) trocada sem contaAnterior, ligada sem autorNome e problema com autorNome", () => {
    expect(lerConteudoContaMp({ evento: "trocada", ...base })).toBeNull();
    expect(
      lerConteudoContaMp({ evento: "ligada", conexaoId: CONEXAO, contaNumero: "222" }),
    ).toBeNull();
    expect(
      lerConteudoContaMp({
        evento: "problema",
        conexaoId: CONEXAO,
        contaNumero: "222",
        autorNome: "X",
      }),
    ).toBeNull();
  });

  it("recusa (null) número com letra, número com 21 dígitos e conexão fora do formato", () => {
    expect(lerConteudoContaMp({ evento: "ligada", ...base, contaNumero: "22a" })).toBeNull();
    expect(
      lerConteudoContaMp({ evento: "ligada", ...base, contaNumero: "1".repeat(21) }),
    ).toBeNull();
    expect(
      lerConteudoContaMp({ evento: "ligada", ...base, conexaoId: CONEXAO.toUpperCase() }),
    ).toBeNull();
    expect(lerConteudoContaMp({ evento: "ligada", ...base, conexaoId: "nao-e-uuid" })).toBeNull();
  });

  it("recusa (null) evento desconhecido, null, texto e o que não é objeto", () => {
    expect(lerConteudoContaMp({ evento: "outro", ...base })).toBeNull();
    expect(lerConteudoContaMp(null)).toBeNull();
    expect(lerConteudoContaMp("ligada")).toBeNull();
    expect(lerConteudoContaMp(undefined)).toBeNull();
  });

  it("aceita o número no limite (20 dígitos) e o nome de 200 letras", () => {
    expect(
      lerConteudoContaMp({ evento: "ligada", ...base, contaNumero: "9".repeat(20) }),
    ).not.toBeNull();
    expect(
      lerConteudoContaMp({ evento: "ligada", ...base, autorNome: "a".repeat(200) }),
    ).not.toBeNull();
    expect(
      lerConteudoContaMp({ evento: "ligada", ...base, autorNome: "a".repeat(201) }),
    ).toBeNull();
  });
});

describe("situacaoDoProblema: o que o aviso de problema diz", () => {
  it("conta indisponível: geral", () => {
    expect(situacaoDoProblema("indisponivel", AGORA)).toEqual({ tipo: "geral" });
  });

  it("sem acesso, com qualquer problema: parou", () => {
    expect(
      situacaoDoProblema(conta({ estado: "sem_acesso", problema: "sem_acesso" }), AGORA),
    ).toEqual({
      tipo: "parou",
    });
    expect(
      situacaoDoProblema(conta({ estado: "sem_acesso", problema: "renovacao_recusada" }), AGORA),
    ).toEqual({ tipo: "parou" });
    expect(situacaoDoProblema(conta({ estado: "sem_acesso", problema: null }), AGORA)).toEqual({
      tipo: "parou",
    });
  });

  it("ligada sem problema: sem efeito", () => {
    expect(situacaoDoProblema(conta({ problema: null }), AGORA)).toEqual({ tipo: "sem_efeito" });
  });

  it("ligada com problema sem_acesso: parou", () => {
    expect(situacaoDoProblema(conta({ problema: "sem_acesso" }), AGORA)).toEqual({ tipo: "parou" });
  });

  it("ligada com outro problema e validade depois de agora: vai parar na data", () => {
    const expiraEm = new Date(AGORA.getTime() + 60_000);
    expect(situacaoDoProblema(conta({ problema: "renovacao_recusada", expiraEm }), AGORA)).toEqual({
      tipo: "vai_parar",
      ate: expiraEm,
    });
  });

  it("ligada com outro problema e validade igual a agora, antes ou nula: vai parar sem data", () => {
    expect(
      situacaoDoProblema(conta({ problema: "renovacao_recusada", expiraEm: AGORA }), AGORA),
    ).toEqual({ tipo: "vai_parar", ate: null });
    const antes = new Date(AGORA.getTime() - 1);
    expect(
      situacaoDoProblema(conta({ problema: "renovacao_recusada", expiraEm: antes }), AGORA),
    ).toEqual({ tipo: "vai_parar", ate: null });
    expect(
      situacaoDoProblema(conta({ problema: "renovacao_recusada", expiraEm: null }), AGORA),
    ).toEqual({ tipo: "vai_parar", ate: null });
  });

  it("limite exato: validade igual a agora não vale; 1 ms depois, vale a data", () => {
    const umMsDepois = new Date(AGORA.getTime() + 1);
    expect(
      situacaoDoProblema(conta({ problema: "renovacao_recusada", expiraEm: umMsDepois }), AGORA),
    ).toEqual({ tipo: "vai_parar", ate: umMsDepois });
  });

  it("encerrando ou desligada: sem efeito, mesmo com problema", () => {
    expect(
      situacaoDoProblema(conta({ estado: "encerrando", problema: "sem_acesso" }), AGORA),
    ).toEqual({ tipo: "sem_efeito" });
    expect(
      situacaoDoProblema(
        conta({ estado: "desligada", problema: "renovacao_recusada", expiraEm: AGORA }),
        AGORA,
      ),
    ).toEqual({ tipo: "sem_efeito" });
  });
});

describe("contaRecebeAgora: quem recebe os pagamentos na hora do envio (D1)", () => {
  // D1: uma linha por entrada da tabela da correção 1 (A1).
  it.each([
    ["indisponivel (a leitura falhou)", "indisponivel", "desconhecido"],
    ["ligada, sem problema", conta({ estado: "ligada", problema: null }), "sim"],
    [
      "ligada, com renovação recusada (ainda cobra até vencer)",
      conta({ estado: "ligada", problema: "renovacao_recusada" }),
      "sim",
    ],
    ["ligada, sem acesso", conta({ estado: "ligada", problema: "sem_acesso" }), "nao"],
    ["sem acesso, sem problema", conta({ estado: "sem_acesso", problema: null }), "nao"],
    ["encerrando, sem problema", conta({ estado: "encerrando", problema: null }), "nao"],
    ["desligada, sem problema", conta({ estado: "desligada", problema: null }), "nao"],
  ] as const)("%s", (_nome, entrada, esperado) => {
    expect(contaRecebeAgora(entrada)).toBe(esperado);
  });
});
