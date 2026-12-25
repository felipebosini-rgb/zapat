import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  cobrancaDaConversaDe,
  entradaDaGuardaDaReserva,
  linhaDePagamento,
  MARCA_DO_LINK,
  semTextosDoSistema,
  TEXTO_CONFERINDO_PAGAMENTO,
  TEXTO_SEM_CONTATO,
  TEXTO_SEM_ENDERECO,
  textoDaReserva,
  trocarLinkDePagamento,
} from "../src/secretaria/cobranca.ts";
import { blocoDeRespostas, montarSistema } from "../src/secretaria/prompt.ts";

/**
 * Textos da cobrança (B1, PR C2, correção 1): o que o sistema escreve sai de duas formas. Quem confere o
 * "sim" (R5) e quem guarda o histórico do modelo tiram ou trocam esses textos. Funções puras, sem banco.
 */

const RESERVA = {
  reservaRotulo: "14:13",
  servicoNome: "Corte",
  dia: "2029-12-29",
  hora: "15:00",
  valorCentavos: 8000,
};
const ENDERECO = "https://painel.teste.exemplo/pagamento/AbCdEfGhIjKlMnOpQrStUv";
const BASE = "https://painel.teste.exemplo/pagamento/";

describe("semTextosDoSistema: a linha e o texto do link não contam como 'proposta mostrada' (R5)", () => {
  it("tira a linha 'Para pagar' que a consulta de reservas manda, e deixa o texto do modelo", () => {
    const linha = linhaDePagamento(RESERVA, ENDERECO);
    const texto = `Posso cancelar? Corte, sábado 29/12 às 15:00, pago ao reservar.\n\n${linha}`;

    const limpo = semTextosDoSistema(texto);

    expect(limpo).not.toContain("Para pagar");
    expect(limpo).not.toContain("https://");
    expect(limpo).toContain("Posso cancelar? Corte, sábado 29/12 às 15:00, pago ao reservar.");
  });

  it("tira o texto da reserva nos dois tons, com e sem 'Pague só'", () => {
    for (const tom of ["formal", "informal"] as const) {
      for (const outraVencida of [false, true]) {
        const texto = textoDaReserva(tom, RESERVA, { endereco: ENDERECO, outraVencida });

        const limpo = semTextosDoSistema(`Veja isto:\n${texto}`);

        expect(limpo).not.toContain("29/12");
        expect(limpo).not.toContain("https://");
        expect(limpo).not.toContain("Pague só");
      }
    }
  });

  it("tira o texto da reserva de teste (sem endereço) e os três textos prontos", () => {
    const teste = textoDaReserva("informal", RESERVA, { endereco: null, outraVencida: false });

    expect(semTextosDoSistema(teste).trim()).toBe("");
    expect(semTextosDoSistema(TEXTO_CONFERINDO_PAGAMENTO).trim()).toBe("");
    expect(semTextosDoSistema(TEXTO_SEM_ENDERECO).trim()).toBe("");
    expect(semTextosDoSistema(TEXTO_SEM_CONTATO).trim()).toBe("");
  });

  it("não mexe no texto do modelo que mostra a proposta, nem numa conversa sem nada do sistema", () => {
    const modelo = "Pode confirmar o corte de sábado às 15:00? Responda sim.";

    expect(semTextosDoSistema(modelo)).toBe(modelo);
    expect(semTextosDoSistema("")).toBe("");
  });
});

describe("trocarLinkDePagamento: o link que o cliente cola não vai ao histórico do modelo", () => {
  it("troca o endereço da própria página de pagamento pelo rótulo", () => {
    const colado = `Já paguei pelo ${ENDERECO}, pode conferir?`;

    expect(trocarLinkDePagamento(colado, BASE)).toBe(
      "Já paguei pelo (link de pagamento), pode conferir?",
    );
  });

  it("deixa os outros endereços como estão (quem barra é a guarda de endereços)", () => {
    const outro = "Pague em https://golpe.com/x e não em outro.";

    expect(trocarLinkDePagamento(outro, BASE)).toBe(outro);
  });

  it("não usa a marca do link enviado pelo sistema (ela é só da mensagem da secretária)", () => {
    expect(trocarLinkDePagamento(ENDERECO, BASE)).not.toContain(MARCA_DO_LINK);
    expect(trocarLinkDePagamento("", BASE)).toBe("");
  });

  // Correção 3, sugestão 3: o cliente cola o link sem "https://"; a referência também não vai ao modelo.
  it("troca o link colado sem https:// pelo rótulo (a referência não vai ao histórico)", () => {
    const semProtocolo =
      "Já paguei pelo painel.teste.exemplo/pagamento/AbCdEfGhIjKlMnOpQrStUv, pode conferir?";

    expect(trocarLinkDePagamento(semProtocolo, BASE)).toBe(
      "Já paguei pelo (link de pagamento), pode conferir?",
    );
  });
});

describe("cobrancaDaConversaDe: a cobrança da conversa vem só quando a conta tem pagamento ligado", () => {
  const pagamento = {
    abrirPagamento: async () => ({ ok: false as const }),
    adiantarConferencia: async () => false,
    enderecoDaPagina: (r: string) => `${BASE}${r}`,
  };

  it("sem configuração do Mercado Pago, ou sem o pagamento montado, não há cobrança (a conversa é a de hoje)", () => {
    expect(cobrancaDaConversaDe(null, pagamento)).toBeUndefined();
    expect(cobrancaDaConversaDe({ ambiente: "producao" }, null)).toBeUndefined();
    expect(cobrancaDaConversaDe(null, null)).toBeUndefined();
  });

  it("com as duas coisas, leva o ambiente e as três ações do pagamento (as mesmas funções)", () => {
    const cobranca = cobrancaDaConversaDe({ ambiente: "teste" }, pagamento);

    expect(cobranca?.ambiente).toBe("teste");
    expect(cobranca?.abrirPagamento).toBe(pagamento.abrirPagamento);
    expect(cobranca?.adiantarConferencia).toBe(pagamento.adiantarConferencia);
    expect(cobranca?.enderecoDaPagina).toBe(pagamento.enderecoDaPagina);
  });

  it("main.ts monta a secretária da conversa com esta função, e o Modo Dono não recebe a cobrança", () => {
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");

    expect(main).toContain("cobrancaDaConversaDe(configMercadoPago, pagamento)");
    const trecho = /const secretaria = criarSecretariaDoAmbiente\(\{[\s\S]*?\n\}\);/u.exec(
      main,
    )?.[0];
    expect(trecho).toContain("cobranca: cobrancaDaConversa");
    const modoDono =
      /const modoDono = [\s\S]*?\n\}\);|const modoDono = [^\n]*/u.exec(main)?.[0] ?? "";
    expect(modoDono).not.toContain("cobranca");
  });
});

describe("entradaDaGuardaDaReserva: a reserva que liga a guarda e os atendimentos confirmados", () => {
  const confirmado = (dia: string, hora: string) => ({ dia, hora });

  it("sem reserva na lista, não há entrada (a guarda fica desligada)", () => {
    expect(
      entradaDaGuardaDaReserva({ reservas: [], confirmados: [], confirmouNesteTurno: false }),
    ).toBeUndefined();
  });

  it("a entrada usa a reserva mais nova da lista e diz se ela foi devolvida", () => {
    const aguardando = entradaDaGuardaDaReserva({
      reservas: [{ situacao: "aguardando", dia: "2029-12-29", hora: "15:00" }],
      confirmados: [],
      confirmouNesteTurno: false,
    });
    const devolvida = entradaDaGuardaDaReserva({
      reservas: [{ situacao: "devolvida", dia: "2029-12-30", hora: "10:00" }],
      confirmados: [],
      confirmouNesteTurno: true,
    });

    expect(aguardando).toEqual({
      dia: "2029-12-29",
      hora: "15:00",
      confirmados: [],
      confirmouNesteTurno: false,
      devolvida: false,
    });
    expect(devolvida).toEqual({
      dia: "2029-12-30",
      hora: "10:00",
      confirmados: [],
      confirmouNesteTurno: true,
      devolvida: true,
    });
  });

  it("com duas reservas pendentes, o atendimento confirmado que coincide em dia ou em hora com qualquer uma sai", () => {
    const entrada = entradaDaGuardaDaReserva({
      reservas: [
        { situacao: "aguardando", dia: "2029-12-29", hora: "15:00" },
        { situacao: "aguardando", dia: "2029-12-30", hora: "11:00" },
      ],
      confirmados: [
        confirmado("2029-12-30", "16:00"),
        confirmado("2029-12-31", "11:00"),
        confirmado("2029-12-31", "09:00"),
      ],
      confirmouNesteTurno: false,
    });

    expect(entrada?.confirmados).toEqual([confirmado("2029-12-31", "09:00")]);
  });

  it("com uma reserva só, nenhum confirmado sai da lista, mesmo que coincida", () => {
    const entrada = entradaDaGuardaDaReserva({
      reservas: [{ situacao: "aguardando", dia: "2029-12-29", hora: "15:00" }],
      confirmados: [confirmado("2029-12-29", "15:00")],
      confirmouNesteTurno: false,
    });

    expect(entrada?.confirmados).toEqual([confirmado("2029-12-29", "15:00")]);
  });
});

describe("textos prontos e linhas: as constantes que a conferência conhece", () => {
  it("a linha que a consulta manda começa por 'Para pagar' e termina com o endereço", () => {
    expect(linhaDePagamento(RESERVA, ENDERECO)).toBe(
      `Para pagar Corte, sábado 29/12 às 15:00, até 14:13: ${ENDERECO}`,
    );
  });
});

describe("perguntas do cliente no bloco do sistema: um endereço que ele escreveu não vira permitido (achado 9)", () => {
  it("a pergunta esperando o responsável e a dispensada saem com '(endereço)' no lugar do link", () => {
    const bloco = blocoDeRespostas({
      respostas: [],
      entregas: [],
      dispensadas: ["Posso pagar pelo site https://golpe.com/x?"],
      esperando: ["Posso pagar em golpe.com/y?"],
    });

    expect(bloco).toContain("(endereço)");
    expect(bloco).not.toContain("golpe.com");
  });

  it("resposta do negócio e entrega do responsável não mudam (são do negócio, não do cliente)", () => {
    const bloco = blocoDeRespostas({
      respostas: [
        { pergunta: "Tem estacionamento?", texto: "Sim: https://estacione.exemplo/x", ativa: true },
      ],
      entregas: [],
      dispensadas: [],
      esperando: [],
    });

    expect(bloco).toContain("https://estacione.exemplo/x");
  });
});

describe("o prompt fixo: a frase sobre pagamento só vale com reserva aguardando (correção 1, achado 10)", () => {
  it("a parte fixa tem a frase condicional e não tem a frase antiga", () => {
    const fixo = montarSistema("")[0]?.texto ?? "";

    expect(fixo).toContain(
      "Se meus_agendamentos mostrar uma reserva aguardando pagamento e o cliente disser que já pagou",
    );
    expect(fixo).toContain(
      "Sem reserva aguardando pagamento, responda sobre pagamento só com as informações do negócio.",
    );
    expect(fixo).not.toContain("Se o pagamento ainda não apareceu");
  });
});
