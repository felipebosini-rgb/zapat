import { describe, expect, it } from "vitest";
import {
  type EstadoDevolucao,
  type FatosDaReserva,
  INTERVALO_ADIANTAR_S,
  LIMITE_PROPOSTOS_POR_CLIENTE,
  type MotivoDevolucao,
  resumirDevolucao,
  type SituacaoDaReserva,
  situacaoDaReserva,
} from "../src/dominio/pagamento.ts";

/**
 * A situação da reserva (fatia B1, PR C, C1 etapa 2). A tabela abaixo é escrita à mão, linha a linha,
 * com o que a secretária deve dizer. Cada linha fixa só os campos que importam; os outros são
 * curingas (`*`) e a linha vale para todos os valores deles. O teste de produto cartesiano confere
 * cada combinação de fatos com as linhas: a combinação alcançável no banco precisa casar com uma
 * linha, e o resultado tem de ser o da linha.
 */

type Origem = FatosDaReserva["statusOriginal"];
type Cobranca = FatosDaReserva["estadoCobranca"];
type Devolucao = FatosDaReserva["devolucao"];

const ORIGENS: readonly Origem[] = ["proposto", "confirmado", "cancelado", "remarcado", "expirado"];
const COBRANCAS: readonly Cobranca[] = ["criando", "aguardando", "paga", "encerrada"];
const DEVOLUCOES: readonly Devolucao[] = [
  null,
  { motivo: "orcamento_usado", estado: "pendente" },
  { motivo: "reserva_cancelada", estado: "feita" },
  { motivo: "horario_ocupado", estado: "falhou" },
];

interface LinhaTabela {
  readonly origem: Origem;
  readonly pago: boolean;
  /** `undefined` = qualquer. */
  readonly atual?: Origem;
  readonly cobranca?: Cobranca;
  readonly prazoPassou?: boolean;
  readonly teste?: boolean;
  /** `"com"` = qualquer devolução; `"sem"` = nenhuma. */
  readonly devolucao?: "com" | "sem";
  readonly esperado: SituacaoDaReserva;
  readonly descricao: string;
}

/** A tabela escrita à mão. A ordem não importa: cada combinação alcançável casa com uma linha só. */
const TABELA: readonly LinhaTabela[] = [
  // Reserva de link ou de secretária ainda sem pagamento.
  {
    origem: "proposto",
    pago: false,
    prazoPassou: false,
    teste: false,
    cobranca: "criando",
    esperado: "abrindo",
    descricao: "dentro do prazo, cobrança sem endereço ainda",
  },
  {
    origem: "proposto",
    pago: false,
    prazoPassou: false,
    teste: false,
    cobranca: "aguardando",
    esperado: "aguardando",
    descricao: "dentro do prazo, com endereço",
  },
  {
    origem: "proposto",
    pago: false,
    prazoPassou: false,
    teste: true,
    esperado: "teste",
    descricao: "conversa de teste com conta de produção (qualquer cobrança, dentro do prazo)",
  },
  {
    origem: "proposto",
    pago: false,
    prazoPassou: true,
    esperado: "vencida",
    descricao: "prazo passou, com ou sem teste, com ou sem devolução",
  },
  {
    origem: "proposto",
    pago: false,
    prazoPassou: false,
    teste: false,
    cobranca: "encerrada",
    esperado: "vencida",
    descricao: "cobrança encerrada dentro do prazo (não deveria acontecer; vira vencida)",
  },
  // Pago: o cliente pagou e o atendimento está ou foi cancelado.
  {
    origem: "confirmado",
    pago: true,
    atual: "confirmado",
    esperado: "confirmada",
    descricao: "pago e confirmado",
  },
  {
    origem: "remarcado",
    pago: true,
    atual: "confirmado",
    esperado: "confirmada",
    descricao: "pago, remarcado, o atual da cadeia confirmado",
  },
  {
    origem: "cancelado",
    pago: true,
    atual: "cancelado",
    esperado: "paga_e_cancelada",
    descricao: "pago, confirmado e depois cancelado pelo dono",
  },
  {
    origem: "remarcado",
    pago: true,
    atual: "cancelado",
    esperado: "paga_e_cancelada",
    descricao: "pago, remarcado e o atual cancelado",
  },
  // Cancelado ou expirado: a devolução manda, se houve.
  {
    origem: "expirado",
    pago: false,
    devolucao: "sem",
    esperado: "vencida",
    descricao: "expirado sem devolução",
  },
  {
    origem: "expirado",
    pago: false,
    devolucao: "com",
    esperado: "devolvida",
    descricao: "expirado com devolução",
  },
  {
    origem: "cancelado",
    pago: false,
    devolucao: "sem",
    esperado: "cancelada",
    descricao: "cancelado sem devolução",
  },
  {
    origem: "cancelado",
    pago: false,
    devolucao: "com",
    esperado: "devolvida",
    descricao: "cancelado com devolução",
  },
];

/**
 * Combinações que o banco pode gravar. Um agendamento sem sucessor tem o atual igual ao original; só
 * `remarcado` tem sucessor, e o atual dele é `confirmado` ou `cancelado`. Pago: a cobrança está
 * `paga` (o pagamento `confirmou` só existe com o agendamento confirmado no COMMIT). Sem pagamento,
 * `confirmado` e `remarcado` não têm cobrança paga: não chegam aqui.
 */
function alcancavel(f: FatosDaReserva): boolean {
  if (f.statusOriginal !== "remarcado" && f.statusAtual !== f.statusOriginal) {
    return false;
  }
  if (
    f.statusOriginal === "remarcado" &&
    f.statusAtual !== "confirmado" &&
    f.statusAtual !== "cancelado"
  ) {
    return false;
  }
  if (f.pago) {
    return (
      f.estadoCobranca === "paga" &&
      (f.statusOriginal === "confirmado" ||
        f.statusOriginal === "remarcado" ||
        f.statusOriginal === "cancelado")
    );
  }
  if (f.estadoCobranca === "paga") {
    return false;
  }
  if (f.statusOriginal === "proposto") {
    return (
      f.estadoCobranca === "criando" ||
      f.estadoCobranca === "aguardando" ||
      f.estadoCobranca === "encerrada"
    );
  }
  // Expirado ou cancelado sem pagamento: a cobrança pode estar em qualquer estado não pago.
  return f.statusOriginal === "expirado" || f.statusOriginal === "cancelado";
}

/** Os fatos de cada combinação do produto cartesiano (tudo o que a função recebe). */
function produto(): FatosDaReserva[] {
  const fatos: FatosDaReserva[] = [];
  for (const statusOriginal of ORIGENS) {
    for (const statusAtual of ORIGENS) {
      for (const estadoCobranca of COBRANCAS) {
        for (const pago of [false, true]) {
          for (const prazoPassou of [false, true]) {
            for (const devolucao of DEVOLUCOES) {
              for (const testeSemCobranca of [false, true]) {
                fatos.push({
                  statusOriginal,
                  statusAtual,
                  estadoCobranca,
                  pago,
                  prazoPassou,
                  devolucao,
                  testeSemCobranca,
                });
              }
            }
          }
        }
      }
    }
  }
  return fatos;
}

/** Uma linha da tabela casa com os fatos? Só os campos que a linha fixa são comparados. */
function casa(linha: LinhaTabela, f: FatosDaReserva): boolean {
  if (linha.origem !== f.statusOriginal || linha.pago !== f.pago) {
    return false;
  }
  if (linha.atual !== undefined && linha.atual !== f.statusAtual) {
    return false;
  }
  if (linha.cobranca !== undefined && linha.cobranca !== f.estadoCobranca) {
    return false;
  }
  if (linha.prazoPassou !== undefined && linha.prazoPassou !== f.prazoPassou) {
    return false;
  }
  if (linha.teste !== undefined && linha.teste !== f.testeSemCobranca) {
    return false;
  }
  if (linha.devolucao === "com" && f.devolucao === null) {
    return false;
  }
  if (linha.devolucao === "sem" && f.devolucao !== null) {
    return false;
  }
  return true;
}

const SITUACOES: readonly SituacaoDaReserva[] = [
  "abrindo",
  "teste",
  "aguardando",
  "vencida",
  "cancelada",
  "devolvida",
  "confirmada",
  "paga_e_cancelada",
];

describe("R2-1. situacaoDaReserva: produto cartesiano contra a tabela escrita à mão", () => {
  it("toda combinação alcançável casa com uma linha, e o resultado é o da linha", () => {
    let alcancaveis = 0;
    for (const f of produto()) {
      const r = situacaoDaReserva(f);
      expect(SITUACOES).toContain(r);
      if (!alcancavel(f)) {
        continue;
      }
      alcancaveis += 1;
      const casadas = TABELA.filter((linha) => casa(linha, f));
      expect(casadas.length, JSON.stringify(f)).toBeGreaterThan(0);
      for (const linha of casadas) {
        expect(r, `${linha.descricao} ${JSON.stringify(f)}`).toBe(linha.esperado);
      }
    }
    // Sanidade: o produto tem muitas combinações e a maioria é alcançável.
    expect(alcancaveis).toBeGreaterThan(100);
  });

  it("devolução num proposto não muda a situação (o cliente ainda pode pagar o valor certo)", () => {
    const base: FatosDaReserva = {
      statusOriginal: "proposto",
      statusAtual: "proposto",
      estadoCobranca: "aguardando",
      pago: false,
      prazoPassou: false,
      devolucao: null,
      testeSemCobranca: false,
    };
    const comDevolucao = {
      ...base,
      devolucao: { motivo: "valor_diferente", estado: "pendente" },
    } as const;
    expect(situacaoDaReserva(base)).toBe("aguardando");
    expect(situacaoDaReserva(comDevolucao)).toBe("aguardando");
  });

  it("confirmada e paga_e_cancelada dependem do atual da cadeia, não do original", () => {
    const remarcadoParaCancelado: FatosDaReserva = {
      statusOriginal: "remarcado",
      statusAtual: "cancelado",
      estadoCobranca: "paga",
      pago: true,
      prazoPassou: true,
      devolucao: null,
      testeSemCobranca: false,
    };
    expect(situacaoDaReserva(remarcadoParaCancelado)).toBe("paga_e_cancelada");
  });
});

describe("resumirDevolucao: o estado que a reserva mostra", () => {
  it("falhou ganha de pendente, que ganha de feita; sem devolução é null", () => {
    expect(resumirDevolucao([])).toBeNull();
    expect(resumirDevolucao(["feita"])).toBe("feita");
    expect(resumirDevolucao(["feita", "pendente"])).toBe("pendente");
    expect(resumirDevolucao(["pendente", "falhou", "feita"])).toBe("falhou");
  });

  it("o tipo de estado e de motivo são os fechados", () => {
    const estados: EstadoDevolucao[] = ["pendente", "feita", "falhou"];
    const motivos: MotivoDevolucao[] = [
      "horario_ocupado",
      "pagamento_repetido",
      "reserva_cancelada",
      "valor_diferente",
      "orcamento_usado",
    ];
    expect(estados).toHaveLength(3);
    expect(motivos).toHaveLength(5);
  });
});

describe("constantes da reserva", () => {
  it("o limite de reservas aguardando e o intervalo do 'já paguei' são os do plano", () => {
    expect(LIMITE_PROPOSTOS_POR_CLIENTE).toBe(2);
    expect(INTERVALO_ADIANTAR_S).toBe(60);
  });
});
