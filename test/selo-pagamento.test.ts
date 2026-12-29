import { describe, expect, it } from "vitest";
import {
  avisoAoCancelar,
  type FatosDoPagamento,
  lerSituacaoVista,
  type PagamentoLido,
  pagamentoQueConfirmou,
  resumirSituacoes,
  seloDoPagamento,
  situacaoDaDevolucao,
  situacaoDoHorario,
} from "../src/dominio/selo-pagamento.ts";

/** Regra pura do selo (B2a, PR E, etapa 1): sem banco. O valor da cobrança de teste é 8000 centavos. */

const RESERVA_ATE = new Date("2027-02-08T13:15:00Z");
const APROVADO_EM = new Date("2027-02-08T13:00:00Z");

function pagamento(extra: Partial<PagamentoLido> = {}): PagamentoLido {
  return {
    mpPagamento: "101",
    situacao: "approved",
    destino: "confirmou",
    valorCentavos: 8000,
    devolvidoCentavos: 0,
    aprovadoEm: APROVADO_EM,
    devolucao: null,
    ...extra,
  };
}

function fatos(...pagamentos: PagamentoLido[]): FatosDoPagamento {
  return { reservaAte: RESERVA_ATE, pagamentos };
}

describe("E2a. confirmou aprovado, sem devolução: pago", () => {
  it("selo pago, com valor, devolvido 0 e restante cheio", () => {
    const selo = seloDoPagamento("confirmado", fatos(pagamento()));
    expect(selo).toEqual({
      situacao: "pago",
      texto: "Pago pelo Mercado Pago",
      confirmado: {
        mpPagamento: "101",
        aprovadoEm: APROVADO_EM,
        valorCentavos: 8000,
        devolvidoCentavos: 0,
        restanteCentavos: 8000,
      },
    });
  });
});

describe("E2b. aprovado com devolução parcial: devolvido em parte", () => {
  it.each([
    [1, 7999],
    [3000, 5000],
    [7999, 1],
  ])("devolvido %i centavos: restante %i", (devolvido, restante) => {
    const selo = seloDoPagamento("confirmado", fatos(pagamento({ devolvidoCentavos: devolvido })));
    expect(selo?.situacao).toBe("devolvido_em_parte");
    expect(selo?.texto).toBe("Pago, devolvido em parte");
    expect(selo?.confirmado?.restanteCentavos).toBe(restante);
    expect(selo?.confirmado?.devolvidoCentavos).toBe(devolvido);
  });
});

describe("E2c. devolvido por inteiro: devolvido", () => {
  it("aprovado com devolvido igual ao valor", () => {
    const selo = seloDoPagamento("cancelado", fatos(pagamento({ devolvidoCentavos: 8000 })));
    expect(selo?.situacao).toBe("devolvido");
    expect(selo?.texto).toBe("Pago e devolvido");
    expect(selo?.confirmado).toMatchObject({
      valorCentavos: 8000,
      devolvidoCentavos: 8000,
      restanteCentavos: 0,
    });
  });

  it("refunded com devolvido 0 e com devolvido 8000: os dois dão o valor inteiro devolvido", () => {
    for (const devolvido of [0, 8000]) {
      const selo = seloDoPagamento(
        "confirmado",
        fatos(pagamento({ situacao: "refunded", devolvidoCentavos: devolvido })),
      );
      expect(selo?.situacao).toBe("devolvido");
      expect(selo?.confirmado).toMatchObject({
        valorCentavos: 8000,
        devolvidoCentavos: 8000,
        restanteCentavos: 0,
      });
    }
  });

  it("refunded com o MP informando menos (3000): o selo mostra o valor inteiro", () => {
    const selo = seloDoPagamento(
      "confirmado",
      fatos(pagamento({ situacao: "refunded", devolvidoCentavos: 3000 })),
    );
    expect(selo?.situacao).toBe("devolvido");
    expect(selo?.confirmado?.devolvidoCentavos).toBe(8000);
  });
});

describe("E2d. contestado: charged_back e in_mediation, com ou sem devolvido", () => {
  it("os três casos dão contestado", () => {
    const casos = [
      pagamento({ situacao: "charged_back" }),
      pagamento({ situacao: "in_mediation" }),
      pagamento({ situacao: "charged_back", devolvidoCentavos: 8000 }),
    ];
    for (const p of casos) {
      const selo = seloDoPagamento("confirmado", fatos(p));
      expect(selo?.situacao).toBe("contestado");
      expect(selo?.texto).toBe("Pagamento contestado");
      expect(selo?.confirmado?.mpPagamento).toBe("101");
    }
  });
});

describe("E2e. sem confirmou: só as devoluções mostram selo", () => {
  it.each([
    ["pendente", "devolucao_pendente", "Devolução em andamento"],
    ["feita", "devolucao_feita", "Valor devolvido"],
    ["falhou", "devolucao_falhou", "Devolução falhou"],
  ] as const)("devolução %s: %s", (estado, situacao, texto) => {
    const selo = seloDoPagamento(
      "cancelado",
      fatos(
        pagamento({
          destino: "devolver",
          devolucao: { estado, motivo: "reserva_cancelada", valorCentavos: 8000 },
        }),
      ),
    );
    expect(selo).toEqual({ situacao, texto, confirmado: null });
  });

  it("duas devoluções, feita e falhou: vale falhou", () => {
    const selo = seloDoPagamento(
      "cancelado",
      fatos(
        pagamento({
          mpPagamento: "201",
          destino: "devolver",
          devolucao: { estado: "feita", motivo: "reserva_cancelada", valorCentavos: 8000 },
        }),
        pagamento({
          mpPagamento: "202",
          destino: "devolver",
          devolucao: { estado: "falhou", motivo: "reserva_cancelada", valorCentavos: 8000 },
        }),
      ),
    );
    expect(selo?.situacao).toBe("devolucao_falhou");
    expect(selo?.confirmado).toBeNull();
  });
});

describe("E2f. sem selo: sem pagamento, pagamento recusado ou fatos nulos", () => {
  it("sem pagamento, pagamento nenhum recusado e fatos nulos: null nos três", () => {
    const recusado = pagamento({ situacao: "rejected", destino: "nenhum" });
    expect(seloDoPagamento("confirmado", fatos())).toBeNull();
    expect(seloDoPagamento("confirmado", fatos(recusado))).toBeNull();
    expect(seloDoPagamento("confirmado", null)).toBeNull();
  });
});

describe("E2g. proposto e remarcado nunca têm selo; cancelado com pago tem", () => {
  it("proposto e remarcado com fatos de pago: null; cancelado com fatos de pago: pago", () => {
    expect(seloDoPagamento("proposto", fatos(pagamento()))).toBeNull();
    expect(seloDoPagamento("remarcado", fatos(pagamento()))).toBeNull();
    expect(seloDoPagamento("cancelado", fatos(pagamento()))?.situacao).toBe("pago");
  });
});

describe("E6a. confirmou aprovado com outra devolução falhou: continua pago", () => {
  it("o pagamento que confirmou manda; a devolução do outro não muda o selo", () => {
    const selo = seloDoPagamento(
      "confirmado",
      fatos(
        pagamento(),
        pagamento({
          mpPagamento: "102",
          destino: "devolver",
          devolucao: { estado: "falhou", motivo: "pagamento_repetido", valorCentavos: 8000 },
        }),
      ),
    );
    expect(selo?.situacao).toBe("pago");
  });
});

describe("pagamentoQueConfirmou: o de destino confirmou, ou nenhum", () => {
  it("devolve o que confirmou, nulo sem fatos ou sem confirmou", () => {
    const confirmou = pagamento();
    expect(pagamentoQueConfirmou(fatos(pagamento({ destino: "devolver" }), confirmou))).toBe(
      confirmou,
    );
    expect(pagamentoQueConfirmou(fatos())).toBeNull();
    expect(pagamentoQueConfirmou(null)).toBeNull();
  });
});

describe("E2h. situação vista pelo horário, nos cinco status", () => {
  it("proposto é aguardando_pagamento com ou sem pagamento; os outros, pago ou confirmado", () => {
    const status = ["proposto", "confirmado", "cancelado", "remarcado", "expirado"] as const;
    for (const s of status) {
      expect(situacaoDoHorario(s, false)).toBe(
        s === "proposto" ? "aguardando_pagamento" : "confirmado",
      );
      expect(situacaoDoHorario(s, true)).toBe(s === "proposto" ? "aguardando_pagamento" : "pago");
    }
  });
});

describe("E2i. lerSituacaoVista: só os três textos exatos", () => {
  it("aceita os três", () => {
    expect(lerSituacaoVista("confirmado")).toBe("confirmado");
    expect(lerSituacaoVista("aguardando_pagamento")).toBe("aguardando_pagamento");
    expect(lerSituacaoVista("pago")).toBe("pago");
  });

  it("recusa vazio, maiúscula, espaço, ausente, nulo, número e lista", () => {
    for (const ruim of ["", "Pago", " pago", undefined, null, 1, ["pago"]]) {
      expect(lerSituacaoVista(ruim)).toBeNull();
    }
  });
});

describe("E23 a E26. aviso antes de cancelar: texto exato por situação", () => {
  it("proposto: a reserva espera o pagamento", () => {
    expect(avisoAoCancelar("proposto", null)).toBe(
      "Esta reserva ainda espera o pagamento. Se o cliente pagar depois, o valor volta para ele sozinho.",
    );
  });

  it("pago: R$ 80,00 e a frase da devolução combinada", () => {
    expect(avisoAoCancelar("confirmado", fatos(pagamento()))).toBe(
      "Este atendimento já foi pago pelo Mercado Pago (R$ 80,00). Cancelar não devolve o dinheiro: combine a devolução com o cliente.",
    );
  });

  it("devolvido: R$ 80,00 já devolvido, sem a frase da devolução", () => {
    expect(avisoAoCancelar("confirmado", fatos(pagamento({ devolvidoCentavos: 8000 })))).toBe(
      "Este atendimento foi pago pelo Mercado Pago e o valor (R$ 80,00) já foi devolvido. Cancelar não mexe em dinheiro.",
    );
  });

  it("devolvido em parte: fala só do que falta (R$ 30,00 devolvidos, R$ 50,00 restantes)", () => {
    expect(avisoAoCancelar("confirmado", fatos(pagamento({ devolvidoCentavos: 3000 })))).toBe(
      "Foram pagos R$ 80,00 e R$ 30,00 já foram devolvidos. Cancelar não devolve os R$ 50,00 restantes: combine com o cliente.",
    );
  });

  it("contestado: sem a frase da devolução", () => {
    expect(avisoAoCancelar("confirmado", fatos(pagamento({ situacao: "in_mediation" })))).toBe(
      "O cliente contestou este pagamento no cartão. O Mercado Pago está tratando do valor: não devolva por fora. Cancelar não muda a contestação.",
    );
  });

  it("cancelado, remarcado e expirado: null, mesmo com pagamento", () => {
    expect(avisoAoCancelar("cancelado", fatos(pagamento()))).toBeNull();
    expect(avisoAoCancelar("remarcado", fatos(pagamento()))).toBeNull();
    expect(avisoAoCancelar("expirado", fatos(pagamento()))).toBeNull();
  });

  it("confirmado sem cobrança, e confirmado só com devolução, não têm aviso", () => {
    expect(avisoAoCancelar("confirmado", null)).toBeNull();
    expect(
      avisoAoCancelar(
        "confirmado",
        fatos(
          pagamento({
            destino: "devolver",
            devolucao: { estado: "pendente", motivo: "reserva_cancelada", valorCentavos: 8000 },
          }),
        ),
      ),
    ).toBeNull();
  });
});

/** Devolução de um pagamento com destino `devolver` (8000 centavos) no estado gravado dado. */
function devolvido(
  estado: "pendente" | "feita" | "falhou",
  extra: Partial<PagamentoLido> = {},
): PagamentoLido {
  return pagamento({
    destino: "devolver",
    situacao: "approved",
    devolvidoCentavos: 0,
    devolucao: { estado, motivo: "reserva_cancelada", valorCentavos: 8000 },
    ...extra,
  });
}

describe("situacaoDaDevolucao: o que o MP informa vale mais que o estado gravado", () => {
  it("sem devolução: nulo", () => {
    expect(situacaoDaDevolucao(pagamento())).toBeNull();
  });

  it("sem informação nova do MP, vale o estado gravado", () => {
    for (const estado of ["pendente", "feita", "falhou"] as const) {
      expect(situacaoDaDevolucao(devolvido(estado))).toBe(estado);
    }
  });

  it("devolvido igual ao valor é feita; um centavo a menos continua falhou", () => {
    expect(situacaoDaDevolucao(devolvido("falhou", { devolvidoCentavos: 8000 }))).toBe("feita");
    expect(situacaoDaDevolucao(devolvido("falhou", { devolvidoCentavos: 7999 }))).toBe("falhou");
  });

  it("refunded é feita mesmo com devolvido 0; charged_back e in_mediation são contestada", () => {
    expect(situacaoDaDevolucao(devolvido("falhou", { situacao: "refunded" }))).toBe("feita");
    expect(situacaoDaDevolucao(devolvido("falhou", { situacao: "charged_back" }))).toBe(
      "contestada",
    );
    expect(situacaoDaDevolucao(devolvido("pendente", { situacao: "in_mediation" }))).toBe(
      "contestada",
    );
  });

  it("feita gravada vence contestação do MP", () => {
    expect(situacaoDaDevolucao(devolvido("feita", { situacao: "charged_back" }))).toBe("feita");
  });
});

describe("E33 (regra). devolução que o MP já fez ou contestou aparece como tal, não como falha", () => {
  it.each([
    [
      "E33a. falhou com refunded, devolvido 0: valor devolvido",
      devolvido("falhou", { situacao: "refunded" }),
      "devolucao_feita",
      "Valor devolvido",
    ],
    [
      "E33b. pendente com approved e devolvido 8000: valor devolvido",
      devolvido("pendente", { devolvidoCentavos: 8000 }),
      "devolucao_feita",
      "Valor devolvido",
    ],
    [
      "E33c. falhou com charged_back, 0: contestado",
      devolvido("falhou", { situacao: "charged_back" }),
      "contestado",
      "Pagamento contestado",
    ],
    [
      "E33d. pendente com in_mediation, 0: contestado",
      devolvido("pendente", { situacao: "in_mediation" }),
      "contestado",
      "Pagamento contestado",
    ],
    [
      "E33e. feita com charged_back, 0: valor devolvido",
      devolvido("feita", { situacao: "charged_back" }),
      "devolucao_feita",
      "Valor devolvido",
    ],
    [
      "E33e. falhou com charged_back e devolvido 8000: valor devolvido",
      devolvido("falhou", { situacao: "charged_back", devolvidoCentavos: 8000 }),
      "devolucao_feita",
      "Valor devolvido",
    ],
    [
      "E33f. falhou com approved e devolvido 3000: devolução falhou",
      devolvido("falhou", { devolvidoCentavos: 3000 }),
      "devolucao_falhou",
      "Devolução falhou",
    ],
    [
      "E33g. falhou com approved e devolvido 7999: devolução falhou",
      devolvido("falhou", { devolvidoCentavos: 7999 }),
      "devolucao_falhou",
      "Devolução falhou",
    ],
    [
      "E33g. falhou com approved e devolvido 0: devolução falhou",
      devolvido("falhou"),
      "devolucao_falhou",
      "Devolução falhou",
    ],
  ] as const)("%s", (_nome, p, situacao, texto) => {
    expect(seloDoPagamento("cancelado", fatos(p))).toEqual({ situacao, texto, confirmado: null });
  });

  it("E33h. duas: falhou com refunded e outra pendente: devolução em andamento", () => {
    const selo = seloDoPagamento(
      "cancelado",
      fatos(
        devolvido("falhou", { mpPagamento: "201", situacao: "refunded" }),
        devolvido("pendente", { mpPagamento: "202" }),
      ),
    );
    expect(selo).toEqual({
      situacao: "devolucao_pendente",
      texto: "Devolução em andamento",
      confirmado: null,
    });
  });

  it("E33j. a ordem das devoluções não muda o resultado: pendente antes de feita dá em andamento", () => {
    const selo = seloDoPagamento(
      "cancelado",
      fatos(
        devolvido("pendente", { mpPagamento: "401" }),
        devolvido("feita", { mpPagamento: "402" }),
      ),
    );
    expect(selo?.situacao).toBe("devolucao_pendente");
  });

  it("uma contestada entre outras devoluções: pagamento contestado, antes das de devolução", () => {
    const selo = seloDoPagamento(
      "cancelado",
      fatos(
        devolvido("pendente", { mpPagamento: "301", situacao: "in_mediation" }),
        devolvido("falhou", { mpPagamento: "302", devolvidoCentavos: 3000 }),
      ),
    );
    expect(selo).toEqual({
      situacao: "contestado",
      texto: "Pagamento contestado",
      confirmado: null,
    });
  });
});

describe("E38 (achado 1). contestada junto de outra devolução: pagamento contestado, nas duas ordens", () => {
  const contestada = (): PagamentoLido =>
    devolvido("falhou", { mpPagamento: "502", situacao: "charged_back" });

  it.each([
    ["pendente", "contestada primeiro"],
    ["pendente", "contestada depois"],
    ["feita", "contestada primeiro"],
    ["feita", "contestada depois"],
    ["falhou", "contestada primeiro"],
    ["falhou", "contestada depois"],
  ] as const)("outra devolução %s, %s: pagamento contestado", (estado, ordem) => {
    const outra = devolvido(estado, { mpPagamento: "501" });
    const pagamentos =
      ordem === "contestada primeiro" ? [contestada(), outra] : [outra, contestada()];
    expect(seloDoPagamento("cancelado", fatos(...pagamentos))).toEqual({
      situacao: "contestado",
      texto: "Pagamento contestado",
      confirmado: null,
    });
  });
});

describe("E36-6 (achado 5). expirada com devolução pendente: devolução em andamento, não nulo", () => {
  it.each(["horario_ocupado", "reserva_cancelada"] as const)("motivo %s", (motivo) => {
    const p = pagamento({
      destino: "devolver",
      devolucao: { estado: "pendente", motivo, valorCentavos: 8000 },
    });
    expect(seloDoPagamento("expirado", fatos(p))).toEqual({
      situacao: "devolucao_pendente",
      texto: "Devolução em andamento",
      confirmado: null,
    });
  });
});

describe("B1 (PR F). uma regra de devolução: situacaoDaDevolucao e resumirSituacoes", () => {
  const TODAS = ["pendente", "feita", "falhou", "contestada"] as const;
  const ORDEM = ["contestada", "falhou", "pendente", "feita"] as const;

  it("resumirSituacoes: lista vazia é nulo, e cada situação sozinha vale ela mesma", () => {
    expect(resumirSituacoes([])).toBeNull();
    for (const s of TODAS) {
      expect(resumirSituacoes([s])).toBe(s);
    }
  });

  it("resumirSituacoes: todo par, nas duas ordens, dá a mais forte (contestada > falhou > pendente > feita)", () => {
    const forca = (s: (typeof TODAS)[number]) => ORDEM.indexOf(s);
    for (const a of TODAS) {
      for (const b of TODAS) {
        const esperado = forca(a) < forca(b) ? a : b;
        expect(resumirSituacoes([a, b]), `${a}, ${b}`).toBe(esperado);
        expect(resumirSituacoes([b, a]), `${b}, ${a}`).toBe(esperado);
      }
    }
  });

  it("resumirSituacoes: contestada ganha de falhou, que ganha de pendente, que ganha de feita", () => {
    expect(resumirSituacoes(["feita", "pendente", "falhou", "contestada"])).toBe("contestada");
    expect(resumirSituacoes(["feita", "pendente", "falhou"])).toBe("falhou");
    expect(resumirSituacoes(["feita", "pendente"])).toBe("pendente");
    expect(resumirSituacoes(["feita", "feita"])).toBe("feita");
  });

  it("situacaoDaDevolucao: sem devolução é nulo; MP com estorno ou devolvido todo vira feita; contestação vence o estado gravado", () => {
    const base = { valorCentavos: 8000, devolvidoCentavos: 0 };
    expect(situacaoDaDevolucao({ ...base, situacao: "approved", devolucao: null })).toBeNull();
    expect(
      situacaoDaDevolucao({
        ...base,
        situacao: "refunded",
        devolucao: { estado: "falhou" },
      }),
    ).toBe("feita");
    expect(
      situacaoDaDevolucao({
        situacao: "approved",
        valorCentavos: 8000,
        devolvidoCentavos: 8000,
        devolucao: { estado: "falhou" },
      }),
    ).toBe("feita");
    expect(
      situacaoDaDevolucao({ ...base, situacao: "charged_back", devolucao: { estado: "pendente" } }),
    ).toBe("contestada");
    expect(
      situacaoDaDevolucao({ ...base, situacao: "in_mediation", devolucao: { estado: "falhou" } }),
    ).toBe("contestada");
    expect(
      situacaoDaDevolucao({ ...base, situacao: "approved", devolucao: { estado: "falhou" } }),
    ).toBe("falhou");
  });
});

describe("PR F, correção 2 (regra pura): contestação no pagamento e conta parada", () => {
  const devolver = (
    estado: "pendente" | "falhou" | "feita",
    extra: Partial<PagamentoLido> = {},
  ): PagamentoLido =>
    pagamento({
      destino: "devolver",
      devolucao: { estado, motivo: "reserva_cancelada", valorCentavos: 8000 },
      ...extra,
    });

  it("a contestação é a situação do pagamento: charged_back e in_mediation são contestada, qualquer que seja a devolução", () => {
    const base = { valorCentavos: 8000, devolvidoCentavos: 0 };
    expect(
      situacaoDaDevolucao({
        ...base,
        situacao: "charged_back",
        devolucao: { estado: "falhou" },
      }),
    ).toBe("contestada");
    expect(
      situacaoDaDevolucao({
        ...base,
        situacao: "in_mediation",
        devolucao: { estado: "pendente" },
      }),
    ).toBe("contestada");
  });

  it("contestação encerrada (pagamento approved de novo): a devolução falhou lê falhou, e a pendente lê pendente", () => {
    const base = { situacao: "approved" as const, valorCentavos: 8000, devolvidoCentavos: 0 };
    expect(situacaoDaDevolucao({ ...base, devolucao: { estado: "falhou" } })).toBe("falhou");
    expect(situacaoDaDevolucao({ ...base, devolucao: { estado: "pendente" } })).toBe("pendente");
  });

  it("devolução já feita continua feita, mesmo com o pagamento contestado (a regra de feita vem antes)", () => {
    expect(
      situacaoDaDevolucao({
        situacao: "charged_back",
        valorCentavos: 8000,
        devolvidoCentavos: 8000,
        devolucao: { estado: "falhou" },
      }),
    ).toBe("feita");
  });

  it("selo do cancelado com a devolução falhou ou pendente e o pagamento contestado: 'Pagamento contestado', sem 'falhou'", () => {
    const selo = seloDoPagamento(
      "cancelado",
      fatos(devolver("falhou", { situacao: "charged_back" })),
    );
    expect(selo).toEqual({
      situacao: "contestado",
      texto: "Pagamento contestado",
      confirmado: null,
    });
    expect(
      seloDoPagamento("cancelado", fatos(devolver("pendente", { situacao: "charged_back" })))
        ?.situacao,
    ).toBe("contestado");
  });

  it("pendente sem conta parada: 'Devolução em andamento'; com conta parada: 'Devolução parada', mesma situação", () => {
    expect(seloDoPagamento("cancelado", fatos(devolver("pendente")))).toEqual({
      situacao: "devolucao_pendente",
      texto: "Devolução em andamento",
      confirmado: null,
    });
    expect(
      seloDoPagamento("cancelado", fatos(devolver("pendente", { contaParada: true }))),
    ).toEqual({
      situacao: "devolucao_pendente",
      texto: "Devolução parada",
      confirmado: null,
    });
  });

  it("basta uma devolução pendente parada entre várias pendentes para dizer 'Devolução parada'", () => {
    const selo = seloDoPagamento(
      "cancelado",
      fatos(devolver("pendente"), devolver("pendente", { contaParada: true })),
    );
    expect(selo?.texto).toBe("Devolução parada");
  });

  it("conta parada numa devolução já feita não muda o selo (só a pendente conta)", () => {
    const selo = seloDoPagamento("cancelado", fatos(devolver("feita", { contaParada: true })));
    expect(selo?.situacao).toBe("devolucao_feita");
    expect(selo?.texto).toBe("Valor devolvido");
  });

  it("conta parada com devolução falhou: o selo é 'Devolução falhou', não 'parada'", () => {
    const selo = seloDoPagamento("cancelado", fatos(devolver("falhou", { contaParada: true })));
    expect(selo?.texto).toBe("Devolução falhou");
  });
});
