import { describe, expect, it } from "vitest";
import {
  contaNaoDevolve,
  type FatosDaDevolucaoAberta,
  podeTentarDeNovo,
  type SituacaoDaDevolucaoAberta,
  situacaoDaDevolucaoAberta,
} from "../src/dominio/devolucao-aberta.ts";

/**
 * A situação de uma devolução aberta (B2a, PR F, etapa A1): cada regra, a ordem entre elas e quem pode
 * pedir nova tentativa. Puro: sem banco e sem rede.
 */

const PROXIMA = new Date("2027-03-01T12:00:00Z");

/** Fatos de uma devolução pendente, sem contestação, com conta ligada e sem problema. */
function fatos(o: Partial<FatosDaDevolucaoAberta> = {}): FatosDaDevolucaoAberta {
  return {
    estado: "pendente",
    erro: null,
    situacaoDoPagamento: "approved",
    proximaEm: PROXIMA,
    conta: { mpUsuario: "1234567890", estado: "ligada", problema: null },
    ...o,
  };
}

const CONTA_PARADA = { mpUsuario: "1234567890", estado: "ligada", problema: "sem_acesso" };
const CONTA_SEM_ACESSO = { mpUsuario: "1234567890", estado: "sem_acesso", problema: null };
const CONTA_DESLIGADA = { mpUsuario: "1234567890", estado: "desligada", problema: null };

describe("D1. contestação vem primeiro", () => {
  it("pagamento charged_back vira contestada, pendente ou falhou", () => {
    const s1 = situacaoDaDevolucaoAberta(fatos({ situacaoDoPagamento: "charged_back" }));
    const s2 = situacaoDaDevolucaoAberta(
      fatos({ estado: "falhou", erro: "saldo", situacaoDoPagamento: "charged_back" }),
    );
    expect(s1).toEqual({ tipo: "contestada" });
    expect(s2).toEqual({ tipo: "contestada" });
  });

  it("pagamento in_mediation vira contestada", () => {
    expect(situacaoDaDevolucaoAberta(fatos({ situacaoDoPagamento: "in_mediation" }))).toEqual({
      tipo: "contestada",
    });
  });

  it("o erro 'contestado' gravado não conta sozinho: com o pagamento approved (contestação encerrada), é falhou com o código", () => {
    expect(situacaoDaDevolucaoAberta(fatos({ estado: "falhou", erro: "contestado" }))).toEqual({
      tipo: "falhou",
      codigo: "contestado",
    });
  });

  it("contestada com conta parada, com conta desligada e com conta nula: sempre contestada", () => {
    const comParada = fatos({
      situacaoDoPagamento: "charged_back",
      conta: CONTA_SEM_ACESSO,
    });
    const comDesligada = fatos({
      situacaoDoPagamento: "in_mediation",
      conta: CONTA_DESLIGADA,
    });
    const semConta = fatos({ situacaoDoPagamento: "charged_back", conta: null });
    expect(situacaoDaDevolucaoAberta(comParada)).toEqual({ tipo: "contestada" });
    expect(situacaoDaDevolucaoAberta(comDesligada)).toEqual({ tipo: "contestada" });
    expect(situacaoDaDevolucaoAberta(semConta)).toEqual({ tipo: "contestada" });
  });
});

describe("D2. conta parada", () => {
  it("conta sem_acesso, pendente ou falhou, vira conta_parada com o número da conta", () => {
    const pendente = situacaoDaDevolucaoAberta(fatos({ conta: CONTA_SEM_ACESSO }));
    const falhou = situacaoDaDevolucaoAberta(
      fatos({ estado: "falhou", erro: "saldo", conta: CONTA_SEM_ACESSO }),
    );
    expect(pendente).toEqual({ tipo: "conta_parada", mpUsuario: "1234567890" });
    expect(falhou).toEqual({ tipo: "conta_parada", mpUsuario: "1234567890" });
  });

  it("conta encerrando com problema sem_acesso é parada", () => {
    const conta = { mpUsuario: "987654", estado: "encerrando", problema: "sem_acesso" };
    expect(situacaoDaDevolucaoAberta(fatos({ conta }))).toEqual({
      tipo: "conta_parada",
      mpUsuario: "987654",
    });
  });

  it("conta encerrando sem problema não é parada: a devolução segue em andamento", () => {
    const conta = { mpUsuario: "987654", estado: "encerrando", problema: null };
    expect(situacaoDaDevolucaoAberta(fatos({ conta }))).toEqual({
      tipo: "em_andamento",
      proximaEm: PROXIMA,
    });
  });

  it("encerrando sem problema e devolução falhou: falhou (não conta parada)", () => {
    const conta = { mpUsuario: "987654", estado: "encerrando", problema: null };
    expect(
      situacaoDaDevolucaoAberta(fatos({ estado: "falhou", erro: "tempo_esgotado", conta })),
    ).toEqual({ tipo: "falhou", codigo: "tempo_esgotado" });
  });

  it("problema sem_acesso com conta ligada é parada", () => {
    expect(situacaoDaDevolucaoAberta(fatos({ conta: CONTA_PARADA }))).toEqual({
      tipo: "conta_parada",
      mpUsuario: "1234567890",
    });
  });
});

describe("D3. conta desligada ou sem conexão", () => {
  it("conta nula vira conta_desligada sem número", () => {
    expect(situacaoDaDevolucaoAberta(fatos({ conta: null }))).toEqual({
      tipo: "conta_desligada",
      mpUsuario: null,
    });
  });

  it("conta desligada vira conta_desligada com o número", () => {
    expect(situacaoDaDevolucaoAberta(fatos({ conta: CONTA_DESLIGADA }))).toEqual({
      tipo: "conta_desligada",
      mpUsuario: "1234567890",
    });
  });
});

describe("D4. falhou e em andamento", () => {
  it("falhou com código devolve o código; sem código, codigo nulo", () => {
    expect(situacaoDaDevolucaoAberta(fatos({ estado: "falhou", erro: "recusado" }))).toEqual({
      tipo: "falhou",
      codigo: "recusado",
    });
    expect(situacaoDaDevolucaoAberta(fatos({ estado: "falhou", erro: null }))).toEqual({
      tipo: "falhou",
      codigo: null,
    });
  });

  it("pendente com conta ligada vira em_andamento; hora passada vira proximaEm nula", () => {
    expect(situacaoDaDevolucaoAberta(fatos({ proximaEm: null }))).toEqual({
      tipo: "em_andamento",
      proximaEm: null,
    });
  });

  it("pendente com conta ligada e próxima tentativa marcada: em_andamento com a hora", () => {
    expect(situacaoDaDevolucaoAberta(fatos())).toEqual({
      tipo: "em_andamento",
      proximaEm: PROXIMA,
    });
  });
});

describe("D5. ordem entre as regras", () => {
  it("conta parada com falhou: conta_parada (a regra da conta vem antes do código)", () => {
    expect(
      situacaoDaDevolucaoAberta(fatos({ estado: "falhou", erro: "recusado", conta: CONTA_PARADA })),
    ).toEqual({ tipo: "conta_parada", mpUsuario: "1234567890" });
  });

  it("conta desligada com falhou: conta_desligada", () => {
    expect(
      situacaoDaDevolucaoAberta(
        fatos({ estado: "falhou", erro: "recusado", conta: CONTA_DESLIGADA }),
      ),
    ).toEqual({ tipo: "conta_desligada", mpUsuario: "1234567890" });
  });
});

describe("D6. quem pode pedir nova tentativa", () => {
  const todas: SituacaoDaDevolucaoAberta[] = [
    { tipo: "contestada" },
    { tipo: "conta_parada", mpUsuario: "1" },
    { tipo: "conta_desligada", mpUsuario: null },
    { tipo: "falhou", codigo: "recusado" },
    { tipo: "em_andamento", proximaEm: null },
  ];

  it("só falhou aceita nova tentativa", () => {
    const aceitas = todas.filter(podeTentarDeNovo).map((s) => s.tipo);
    expect(aceitas).toEqual(["falhou"]);
  });
});

describe("PR F, etapa 2. contaNaoDevolve: a condição única de conta que não devolve", () => {
  it("sem linha de conta (nula) não devolve", () => {
    expect(contaNaoDevolve(null)).toBe(true);
  });

  it("ligada e sem problema devolve", () => {
    expect(contaNaoDevolve({ estado: "ligada", problema: null })).toBe(false);
  });

  it("sem acesso (pelo estado) não devolve, com ou sem problema", () => {
    expect(contaNaoDevolve({ estado: "sem_acesso", problema: null })).toBe(true);
    expect(contaNaoDevolve({ estado: "sem_acesso", problema: "sem_acesso" })).toBe(true);
  });

  it("desligada não devolve", () => {
    expect(contaNaoDevolve({ estado: "desligada", problema: null })).toBe(true);
  });

  it("ligada com problema sem acesso não devolve", () => {
    expect(contaNaoDevolve({ estado: "ligada", problema: "sem_acesso" })).toBe(true);
  });

  it("encerrando sem problema devolve; encerrando com problema sem acesso não devolve", () => {
    expect(contaNaoDevolve({ estado: "encerrando", problema: null })).toBe(false);
    expect(contaNaoDevolve({ estado: "encerrando", problema: "sem_acesso" })).toBe(true);
  });

  it("a lista e a condição dizem o mesmo para cada estado de conta (conta parada ou desligada)", () => {
    for (const estado of ["ligada", "encerrando", "sem_acesso", "desligada"]) {
      for (const problema of [null, "sem_acesso"]) {
        const conta = { mpUsuario: "1234567890", estado, problema };
        const situacao = situacaoDaDevolucaoAberta(fatos({ conta }));
        const parada = situacao.tipo === "conta_parada" || situacao.tipo === "conta_desligada";
        expect(parada, `${estado} / ${problema}`).toBe(contaNaoDevolve(conta));
      }
    }
  });
});
