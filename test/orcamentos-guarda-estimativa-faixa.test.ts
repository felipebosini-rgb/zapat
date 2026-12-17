import { describe, expect, it } from "vitest";
import { aplicarGuardas, type EntradaGuardas } from "../src/secretaria/guardas-saida.ts";

/**
 * OB-G17: a estimativa sem moeda (R18) em conversa com orçamentos ligados (fatia 2.1a, PR B, 2ª revisão).
 *  - a faixa herda a unidade do segundo número: "30 a 40 minutos", "14 ou 15h", "2 ou 3 pessoas";
 *  - os contornos de quem tenta dizer o preço sem "R$" ("ficaria 400", "entre 300 e 400", "dá 400",
 *    "400 dólares"...) são barrados.
 *
 * Casos inevitavelmente ambíguos escolhidos como BARRADOS (a secretária reescreve): número solto depois
 * de "até" ou "entre" ("até 18", "entre 14 e 16", "de 14 a 16"), "dá"/"deve dar"/"sairia" com número
 * sem unidade e "N mais ou menos" sem unidade. Horários e durações têm sempre a unidade ou "às".
 */

const BASE: EntradaGuardas = {
  texto: "",
  informarPrecos: true,
  precosCentavos: [5000],
  resumoDaProposta: null,
  precosMinimosCentavos: [18_000],
  valoresLiberadosCentavos: [35_000],
  percentuaisLiberados: [10],
  orcamentosLigados: true,
};

const motivoDe = (texto: string, ligados = true): string => {
  const { orcamentosLigados: _, ...resto } = BASE;
  const r = aplicarGuardas({ ...resto, texto, ...(ligados ? { orcamentosLigados: true } : {}) });
  return r.ok ? "ok" : r.motivo;
};

describe("OB-G17a. a faixa herda a unidade do segundo número", () => {
  it.each([
    "O serviço leva uns 30 a 40 minutos.",
    "Geralmente 30 a 40 minutos",
    "Leva cerca de 40 a 50 minutos",
    "Leva em torno de 1 a 2 horas",
    "Geralmente 2 a 3 semanas",
    "São uns 2 ou 3 dias",
    "Seria 14 ou 15h?",
    "Seria 9 ou 10 da manhã?",
    "Seria 2 ou 3 pessoas?",
    "seria 10 e meia",
    "Seria vinte para as cinco?",
    "normalmente trinta a quarenta minutos",
    "Uns 2 técnicos vão",
    "Costuma levar de 2 a 3 horas",
    "Costuma durar 2 a 3 dias",
    "Geralmente leva 1h a 1h30",
    "Leva uns 90 min; seria 14 ou 15h?",
    "Seria quinze ou dezesseis horas?",
    "Geralmente trinta ou quarenta minutos",
    "Normalmente umas 2 a 3 sessões",
    "Entre 9 e 10h a agenda está livre",
    "Entre 2 e 3 pessoas cabem na sala",
    "Posso atender entre 14 e 16h",
    "Costuma ficar entre 2 e 3 horas",
    "De 9 a 12 de dezembro estamos fechados",
    "Fica de 2 a 3 vezes por semana",
    "Normalmente 2 visitas",
    "Ficou em 2º lugar",
    "Você seria a 3ª da fila",
    "Geralmente 3 a 4 técnicos",
  ])("não barra: %j", (texto) => {
    expect(motivoDe(texto)).toBe("ok");
  });

  it.each([
    "Posso marcar às 14h",
    "Fica para dia 20",
    "Ficou marcado para dia 20",
    "Atendemos até as 18h",
    "Atendemos até dia 20",
    "O desconto vale até 31/12",
    "Posso esperar até 10 minutos",
    "Cabem no máximo 2 pessoas",
    "Chegue com no mínimo 30 minutos de antecedência",
    "Atendemos de segunda a sexta, das 9 às 18",
    "Fica na Rua das Flores, 400",
    "Rua das Flores, 400, centro",
    "Avenida Brasil, 1500 - sala 12",
    "Fica na sala 12",
    "O número do protocolo é 12345",
    "Meu telefone é 11 99999-0000",
    "Seria às 9 ou às 10?",
    "Costuma levar uns 40 minutos",
    "Por volta das 15",
    "Fica em 2 sessões",
    "Aproximadamente 1h30",
    "Seria dia 15 de janeiro",
    "Fica a 200 metros do metrô",
    "Fica uma delícia",
    "Seria bom chegar uns 10 minutinhos antes",
    "Você tem 3 horários: 9, 10 e 11h",
    "Posso dar uma sugestão?",
    "Isso deve dar certo",
    "Vai sair às 14h",
    "Vai sair em 2 dias",
    "Deve dar 30 minutos",
    "Orçamento enviado ontem",
    "O orçamento aceito vale por 7 dias",
    "O orçamento vale até 17/12",
    "Fica na casa 12",
  ])("continua passando: %j", (texto) => {
    expect(motivoDe(texto)).toBe("ok");
  });
});

describe("OB-G17b. contornos da estimativa sem moeda", () => {
  it.each([
    "ficaria 400",
    "Ficará em 400",
    "vai sair 400",
    "sairia 400",
    "deve dar 400",
    "dá 400",
    "Dá uns 400",
    "na faixa de 400",
    "na casa dos 400",
    "entre 300 e 400",
    "de 300 a 400",
    "de 300 até 400",
    "até 400",
    "no máximo 400",
    "no mínimo 400",
    "o orçamento é 400",
    "orçamento: 400",
    "investimento de 400",
    "400 mais ou menos",
    "400, por aí",
    "400 ou mais",
    "deve dar quatrocentos",
    "na faixa de quatrocentos",
    "entre trezentos e quatrocentos",
    "até quatrocentos",
    "400 dólares",
    "RS 400",
    "R 400 reais",
    "USD 400",
    "400 euros",
    "€ 400",
    "estimativa de 400",
    "custaria 400",
    "ficando 400",
    "orçamento aproximado 400",
  ])("barra: %j", (texto) => {
    expect(motivoDe(texto)).toBe("valor_fora_da_tabela");
  });

  it("dólar, euro e RS são lidos como moeda: 'RS 50' vale como R$ 50 (preço de tabela), 'US$ 50' e '50 dólares' nunca", () => {
    expect(motivoDe("O corte é RS 50")).toBe("ok");
    expect(motivoDe("O corte é 50 dólares")).toBe("valor_fora_da_tabela");
    expect(motivoDe("O corte é € 50")).toBe("valor_fora_da_tabela");
    expect(motivoDe("O orçamento é RS 350")).toBe("ok");
  });

  it("sem a entrada de orçamentos ligados, a guarda é a de sempre", () => {
    for (const t of [
      "ficaria 400",
      "entre 300 e 400",
      "até 400",
      "dá 400",
      "400 dólares",
      "orçamento: 400",
    ]) {
      expect(motivoDe(t, false)).toBe("ok");
    }
  });
});
