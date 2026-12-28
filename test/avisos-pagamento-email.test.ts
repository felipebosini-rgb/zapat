import { describe, expect, it } from "vitest";
import { diaDoAviso } from "../src/avisos/envio.ts";
import {
  ASSUNTOS_CONTA_MERCADO_PAGO,
  type DadosContaMercadoPago,
  type FatoDaConta,
  modeloContaMercadoPago,
} from "../src/email/modelos.ts";

/**
 * Aviso da conta do Mercado Pago (B2a, PR C, etapa 2): o texto inteiro de cada fato, o assunto, o link
 * e a escapagem. Puro: sem banco e sem rede.
 */

const LINK = "https://painel.teste/painel/pagamento";
const FRASE_LIGADA =
  "Se não foi você, entre no painel, troque a senha e desligue a conta em Pagamento.";
const FRASE_DESLIGADA =
  "Se não foi você, entre no painel, troque a senha e confira a conta em Pagamento.";
const DEVOLUCOES =
  "As devoluções de pagamentos já feitos continuam saindo da conta anterior, enquanto ela tiver acesso.";

function dados(fato: FatoDaConta, o: Partial<DadosContaMercadoPago> = {}): DadosContaMercadoPago {
  return {
    para: "dono@teste.local",
    nome: "Ana",
    empresaNome: "Cervejaria Teste",
    quando: "05/01/2027 às 09:30",
    contaNumero: "222",
    rotulo: "Maria Souza (m***@exemplo.com.br)",
    fato,
    painelUrlBase: "https://painel.teste",
    ...o,
  };
}

describe("AC-M. o aviso da conta do Mercado Pago (texto, assunto e link)", () => {
  it("AC-M1. ligada, com nome da conta: texto inteiro, assunto e frase de 'não foi você'", () => {
    const m = modeloContaMercadoPago(
      dados({ tipo: "ligada", autorNome: "Bruno Dono", recebe: "sim" }),
    );
    expect(m.assunto).toBe("Conta do Mercado Pago ligada");
    expect(m.texto).toBe(
      [
        "Olá, Ana.",
        "",
        "Bruno Dono ligou uma conta do Mercado Pago na empresa Cervejaria Teste, em 05/01/2027 às 09:30.",
        "",
        "Conta: Maria Souza (m***@exemplo.com.br), número 222.",
        "",
        "Os pagamentos feitos ao reservar vão para essa conta.",
        "",
        "Para ver a conta, entre no painel:",
        LINK,
        "",
        FRASE_LIGADA,
      ].join("\n"),
    );
  });

  it("AC-M2. ligada, sem nome da conta: 'número 222' sozinho", () => {
    const m = modeloContaMercadoPago(
      dados({ tipo: "ligada", autorNome: "Bruno Dono", recebe: "sim" }, { rotulo: null }),
    );
    expect(m.texto).toContain("Conta: número 222.");
    expect(m.texto).not.toContain("Maria");
  });

  it("AC-M3. trocada: conta nova, conta anterior e as duas frases de pagamentos", () => {
    const m = modeloContaMercadoPago(
      dados({ tipo: "trocada", autorNome: "Bruno Dono", contaAnterior: "111", recebe: "sim" }),
    );
    expect(m.assunto).toBe("Conta do Mercado Pago trocada");
    expect(m.texto).toBe(
      [
        "Olá, Ana.",
        "",
        "Bruno Dono trocou a conta do Mercado Pago da empresa Cervejaria Teste, em 05/01/2027 às 09:30.",
        "",
        "Conta nova: Maria Souza (m***@exemplo.com.br), número 222.",
        "",
        "Conta anterior: número 111.",
        "",
        `Os novos pagamentos vão para a conta nova. ${DEVOLUCOES}`,
        "",
        "Para ver a conta, entre no painel:",
        LINK,
        "",
        FRASE_LIGADA,
      ].join("\n"),
    );
  });

  it("AC-M4. desligada: texto inteiro com 'confira a conta', sem 'desligue'", () => {
    const m = modeloContaMercadoPago(
      dados({ tipo: "desligada", autorNome: "Bruno Dono" }, { rotulo: null }),
    );
    expect(m.assunto).toBe("Conta do Mercado Pago desligada");
    expect(m.texto).toBe(
      [
        "Olá, Ana.",
        "",
        "Bruno Dono desligou a conta do Mercado Pago da empresa Cervejaria Teste, em 05/01/2027 às 09:30.",
        "",
        "Conta: número 222.",
        "",
        'Serviços "Paga ao reservar" deixam de ser marcados pelo link e pela secretária até uma conta ser ligada.',
        "",
        "Para ver a conta, entre no painel:",
        LINK,
        "",
        FRASE_DESLIGADA,
      ].join("\n"),
    );
    expect(m.texto).not.toContain("desligue a conta");
  });

  it("AC-M5. vai_parar com data: 'Ligue a conta de novo antes de DD/MM/AAAA', sem frase de 'não foi você'", () => {
    const m = modeloContaMercadoPago(dados({ tipo: "vai_parar", ate: "27/01/2027" }));
    expect(m.assunto).toBe("O Mercado Pago não renovou a ligação da sua conta");
    expect(m.texto).toBe(
      [
        "Olá, Ana.",
        "",
        "O Mercado Pago não renovou a ligação da conta da empresa Cervejaria Teste. O problema apareceu em 05/01/2027 às 09:30.",
        "",
        "Conta: Maria Souza (m***@exemplo.com.br), número 222.",
        "",
        "Ligue a conta de novo antes de 27/01/2027 para não parar de cobrar.",
        "",
        "Para ver a conta, entre no painel:",
        LINK,
      ].join("\n"),
    );
    expect(m.texto).not.toContain("Se não foi você");
  });

  it("AC-M6. vai_parar sem data: 'Ligue a conta de novo para não parar de cobrar.'", () => {
    const m = modeloContaMercadoPago(dados({ tipo: "vai_parar", ate: null }, { rotulo: null }));
    expect(m.texto).toContain("Ligue a conta de novo para não parar de cobrar.");
    expect(m.texto).not.toContain("até");
  });

  it("AC-M7. parou: assunto, frase de serviços e sem frase de 'não foi você'", () => {
    const m = modeloContaMercadoPago(dados({ tipo: "parou" }));
    expect(m.assunto).toBe("Sua conta do Mercado Pago parou de cobrar");
    expect(m.texto).toBe(
      [
        "Olá, Ana.",
        "",
        "A conta do Mercado Pago da empresa Cervejaria Teste parou de cobrar. O problema apareceu em 05/01/2027 às 09:30.",
        "",
        "Conta: Maria Souza (m***@exemplo.com.br), número 222.",
        "",
        'Serviços "Paga ao reservar" não são marcados pelo link nem pela secretária até a conta ser ligada de novo.',
        "",
        "Para ver a conta, entre no painel:",
        LINK,
      ].join("\n"),
    );
  });

  it("AC-M8. problema_geral: o texto geral e a orientação de abrir Pagamento", () => {
    const m = modeloContaMercadoPago(dados({ tipo: "problema_geral" }, { rotulo: null }));
    expect(m.assunto).toBe("Problema na ligação com o Mercado Pago");
    expect(m.texto).toBe(
      [
        "Olá, Ana.",
        "",
        "A ligação da empresa Cervejaria Teste com o Mercado Pago teve um problema. Ele apareceu em 05/01/2027 às 09:30.",
        "",
        "Conta: número 222.",
        "",
        "Abra Pagamento no painel para ver a situação.",
        "",
        "Para ver a conta, entre no painel:",
        LINK,
      ].join("\n"),
    );
  });

  it("AC-M9. os assuntos são os fixos por tipo de fato", () => {
    expect(ASSUNTOS_CONTA_MERCADO_PAGO).toEqual({
      ligada: "Conta do Mercado Pago ligada",
      trocada: "Conta do Mercado Pago trocada",
      desligada: "Conta do Mercado Pago desligada",
      vai_parar: "O Mercado Pago não renovou a ligação da sua conta",
      parou: "Sua conta do Mercado Pago parou de cobrar",
      problema_geral: "Problema na ligação com o Mercado Pago",
    });
  });

  it("AC-M10. o link sai do endereço do painel (a volta por /painel/pagamento) e o HTML leva 'Abrir Pagamento'", () => {
    const m = modeloContaMercadoPago(dados({ tipo: "parou" }));
    expect(m.html).toContain(`<a href="${LINK}">Abrir Pagamento</a>`);
    expect(m.html).toContain("<p>Para ver a conta, entre no painel:</p>");
  });

  it("AC-M11. a frase 'Se não foi você' só aparece em ligada, trocada e desligada", () => {
    const comFrase: FatoDaConta[] = [
      { tipo: "ligada", autorNome: "Bruno", recebe: "sim" },
      { tipo: "trocada", autorNome: "Bruno", contaAnterior: "111", recebe: "sim" },
      { tipo: "desligada", autorNome: "Bruno" },
    ];
    const semFrase: FatoDaConta[] = [
      { tipo: "vai_parar", ate: null },
      { tipo: "parou" },
      { tipo: "problema_geral" },
    ];
    for (const fato of comFrase) {
      expect(modeloContaMercadoPago(dados(fato)).texto).toContain("Se não foi você");
    }
    for (const fato of semFrase) {
      expect(modeloContaMercadoPago(dados(fato)).texto).not.toContain("Se não foi você");
      expect(modeloContaMercadoPago(dados(fato)).html).not.toContain("Se não foi você");
    }
  });

  it("AC-M12. nome, empresa, autor e rótulo com marcação saem escapados no HTML e cruos no texto", () => {
    const m = modeloContaMercadoPago(
      dados(
        { tipo: "ligada", autorNome: "<b>Autor</b>", recebe: "sim" },
        { nome: "<b>Ana</b>", empresaNome: "<b>Emp</b>", rotulo: "<b>Conta</b> (x)" },
      ),
    );
    expect(m.html).toContain("&lt;b&gt;Ana&lt;/b&gt;");
    expect(m.html).toContain("&lt;b&gt;Emp&lt;/b&gt;");
    expect(m.html).toContain("&lt;b&gt;Autor&lt;/b&gt;");
    expect(m.html).toContain("&lt;b&gt;Conta&lt;/b&gt; (x), número 222");
    expect(m.html).not.toContain("<b>");
    expect(m.texto).toContain("<b>Ana</b>");
  });

  it("AC-M13. quebra de linha em qualquer campo vira espaço e não muda o número de linhas do texto", () => {
    const limpo = modeloContaMercadoPago(
      dados({ tipo: "trocada", autorNome: "Bruno Dono", contaAnterior: "111", recebe: "sim" }),
    );
    const quebrado = modeloContaMercadoPago(
      dados(
        { tipo: "trocada", autorNome: "Bruno\r\nDono", contaAnterior: "111", recebe: "sim" },
        { nome: "Ana\nOutra", empresaNome: "Emp\u2028X", rotulo: "Conta\u0000Y" },
      ),
    );
    expect(quebrado.texto.split("\n")).toHaveLength(limpo.texto.split("\n").length);
    expect(quebrado.texto.startsWith("Olá, Ana Outra.\n")).toBe(true);
    expect(quebrado.texto).toContain("Bruno Dono trocou a conta do Mercado Pago da empresa Emp X");
    expect(quebrado.texto).toContain("Conta nova: Conta Y, número 222.");
    expect(quebrado.texto.includes("\r")).toBe(false);
    expect(quebrado.texto.includes("\u2028")).toBe(false);
    expect(quebrado.texto.includes("\u0000")).toBe(false);
  });

  it("AC-M14. a data de 'até' sai do dia no fuso da empresa (02:30 UTC de 6/1 é 5/1 em São Paulo)", () => {
    expect(diaDoAviso(new Date("2027-01-06T02:30:00.000Z"), "America/Sao_Paulo")).toBe(
      "05/01/2027",
    );
    expect(diaDoAviso(new Date("2027-01-27T12:00:00.000Z"), "America/Sao_Paulo")).toBe(
      "27/01/2027",
    );
  });
});

describe("AC-R. o que a ligação e a troca dizem sobre o recebimento (correção 1, B2a PR C)", () => {
  const LINHA_NAO_RECEBE_LIGADA =
    "Nenhuma cobrança nova vai para essa conta. Veja a situação atual em Pagamento.";
  const LINHA_NAO_RECEBE_TROCADA =
    "Nenhuma cobrança nova vai para a conta nova. Veja a situação atual em Pagamento.";
  const LINHA_DESCONHECIDA = "Veja em Pagamento qual conta recebe agora.";

  it("D2a. ligada, recebe 'nao': texto inteiro, com a frase de conferir (como desligada)", () => {
    const m = modeloContaMercadoPago(
      dados({ tipo: "ligada", autorNome: "Bruno Dono", recebe: "nao" }),
    );
    expect(m.texto).toBe(
      [
        "Olá, Ana.",
        "",
        "Bruno Dono ligou uma conta do Mercado Pago na empresa Cervejaria Teste, em 05/01/2027 às 09:30.",
        "",
        "Conta: Maria Souza (m***@exemplo.com.br), número 222.",
        "",
        LINHA_NAO_RECEBE_LIGADA,
        "",
        "Para ver a conta, entre no painel:",
        LINK,
        "",
        FRASE_DESLIGADA,
      ].join("\n"),
    );
  });

  it("D2b. trocada, recebe 'nao': texto inteiro, com a frase de conferir e as duas frases de pagamentos", () => {
    const m = modeloContaMercadoPago(
      dados({ tipo: "trocada", autorNome: "Bruno Dono", contaAnterior: "111", recebe: "nao" }),
    );
    expect(m.texto).toBe(
      [
        "Olá, Ana.",
        "",
        "Bruno Dono trocou a conta do Mercado Pago da empresa Cervejaria Teste, em 05/01/2027 às 09:30.",
        "",
        "Conta nova: Maria Souza (m***@exemplo.com.br), número 222.",
        "",
        "Conta anterior: número 111.",
        "",
        `${LINHA_NAO_RECEBE_TROCADA} ${DEVOLUCOES}`,
        "",
        "Para ver a conta, entre no painel:",
        LINK,
        "",
        FRASE_DESLIGADA,
      ].join("\n"),
    );
  });

  it("D2c. ligada, recebe 'sim' ou 'desconhecido': a linha certa e a frase de desligar", () => {
    const sim = modeloContaMercadoPago(
      dados({ tipo: "ligada", autorNome: "Bruno Dono", recebe: "sim" }),
    ).texto;
    expect(sim).toContain("\nOs pagamentos feitos ao reservar vão para essa conta.\n");
    expect(sim).not.toContain("Nenhuma cobrança nova");
    expect(sim.endsWith(FRASE_LIGADA)).toBe(true);

    const desconhecido = modeloContaMercadoPago(
      dados({ tipo: "ligada", autorNome: "Bruno Dono", recebe: "desconhecido" }),
    ).texto;
    expect(desconhecido).toContain(`\n${LINHA_DESCONHECIDA}\n`);
    expect(desconhecido).not.toContain("vão para essa conta");
    expect(desconhecido.endsWith(FRASE_LIGADA)).toBe(true);
  });

  it("D2d. trocada, recebe 'sim' ou 'desconhecido': a linha certa, a devolução inteira e a frase de desligar", () => {
    const sim = modeloContaMercadoPago(
      dados({ tipo: "trocada", autorNome: "Bruno Dono", contaAnterior: "111", recebe: "sim" }),
    ).texto;
    expect(sim).toContain(`\nOs novos pagamentos vão para a conta nova. ${DEVOLUCOES}\n`);
    expect(sim).not.toContain("Nenhuma cobrança nova");
    expect(sim.endsWith(FRASE_LIGADA)).toBe(true);

    const desconhecido = modeloContaMercadoPago(
      dados({
        tipo: "trocada",
        autorNome: "Bruno Dono",
        contaAnterior: "111",
        recebe: "desconhecido",
      }),
    ).texto;
    expect(desconhecido).toContain(`\n${LINHA_DESCONHECIDA} ${DEVOLUCOES}\n`);
    expect(desconhecido.endsWith(FRASE_LIGADA)).toBe(true);
  });

  it("D2e. a devolução sempre diz 'enquanto ela tiver acesso' (vale com a anterior sem acesso também)", () => {
    const m = modeloContaMercadoPago(
      dados({ tipo: "trocada", autorNome: "Bruno Dono", contaAnterior: "111", recebe: "sim" }),
    );
    expect(m.texto).toContain("enquanto ela tiver acesso.");
  });

  it("D3. quebra de linha no autor, em ligada, trocada e desligada: sai 'Bruno Dono' e o mesmo número de linhas", () => {
    const fatos = [
      (autor: string) => ({ tipo: "ligada", autorNome: autor, recebe: "sim" }) as const,
      (autor: string) =>
        ({ tipo: "trocada", autorNome: autor, contaAnterior: "111", recebe: "sim" }) as const,
      (autor: string) => ({ tipo: "desligada", autorNome: autor }) as const,
    ];
    for (const fato of fatos) {
      const limpo = modeloContaMercadoPago(dados(fato("Bruno Dono")));
      const quebrado = modeloContaMercadoPago(dados(fato("Bruno\nDono")));
      expect(quebrado.texto).toContain("Bruno Dono");
      expect(quebrado.texto.includes("Bruno\nDono")).toBe(false);
      expect(quebrado.texto.split("\n")).toHaveLength(limpo.texto.split("\n").length);
      expect(quebrado.assunto).toBe(limpo.assunto);
    }
  });
});

describe("AC-H. o HTML leva cada linha do meio e a frase final (correção 2, revisão 2)", () => {
  // As linhas abaixo são escritas por extenso. Aspas viram &quot;, como `escapar` em src/web/html.ts.
  const SERVICOS_DESLIGADA =
    "Serviços &quot;Paga ao reservar&quot; deixam de ser marcados pelo link e pela secretária até uma conta ser ligada.";
  const SERVICOS_PARADA =
    "Serviços &quot;Paga ao reservar&quot; não são marcados pelo link nem pela secretária até a conta ser ligada de novo.";

  it("AC-H1. ligada com recebe 'sim': a linha dos pagamentos e a frase de desligar no HTML", () => {
    const m = modeloContaMercadoPago(
      dados({ tipo: "ligada", autorNome: "Bruno Dono", recebe: "sim" }),
    );
    expect(m.html).toContain(
      "<p>Bruno Dono ligou uma conta do Mercado Pago na empresa Cervejaria Teste, em 05/01/2027 às 09:30.</p>",
    );
    expect(m.html).toContain("<p>Conta: Maria Souza (m***@exemplo.com.br), número 222.</p>");
    expect(m.html).toContain("<p>Os pagamentos feitos ao reservar vão para essa conta.</p>");
    expect(m.html).toContain(`<p>${FRASE_LIGADA}</p>`);
  });

  it("AC-H2. ligada com recebe 'nao': a linha 'Nenhuma cobrança nova' e a frase de conferir no HTML", () => {
    const m = modeloContaMercadoPago(
      dados({ tipo: "ligada", autorNome: "Bruno Dono", recebe: "nao" }),
    );
    expect(m.html).toContain(
      "<p>Bruno Dono ligou uma conta do Mercado Pago na empresa Cervejaria Teste, em 05/01/2027 às 09:30.</p>",
    );
    expect(m.html).toContain("<p>Conta: Maria Souza (m***@exemplo.com.br), número 222.</p>");
    expect(m.html).toContain(
      "<p>Nenhuma cobrança nova vai para essa conta. Veja a situação atual em Pagamento.</p>",
    );
    expect(m.html).toContain(`<p>${FRASE_DESLIGADA}</p>`);
  });

  it("AC-H3. trocada com recebe 'sim': as linhas, a devolução inteira e a frase de desligar no HTML", () => {
    const m = modeloContaMercadoPago(
      dados({ tipo: "trocada", autorNome: "Bruno Dono", contaAnterior: "111", recebe: "sim" }),
    );
    expect(m.html).toContain(
      "<p>Bruno Dono trocou a conta do Mercado Pago da empresa Cervejaria Teste, em 05/01/2027 às 09:30.</p>",
    );
    expect(m.html).toContain("<p>Conta nova: Maria Souza (m***@exemplo.com.br), número 222.</p>");
    expect(m.html).toContain("<p>Conta anterior: número 111.</p>");
    expect(m.html).toContain(
      "<p>Os novos pagamentos vão para a conta nova. As devoluções de pagamentos já feitos continuam saindo da conta anterior, enquanto ela tiver acesso.</p>",
    );
    expect(m.html).toContain(`<p>${FRASE_LIGADA}</p>`);
  });

  it("AC-H4. trocada com recebe 'nao': a última linha do meio e a frase de conferir no HTML", () => {
    const m = modeloContaMercadoPago(
      dados({ tipo: "trocada", autorNome: "Bruno Dono", contaAnterior: "111", recebe: "nao" }),
    );
    expect(m.html).toContain(
      "<p>Bruno Dono trocou a conta do Mercado Pago da empresa Cervejaria Teste, em 05/01/2027 às 09:30.</p>",
    );
    expect(m.html).toContain("<p>Conta nova: Maria Souza (m***@exemplo.com.br), número 222.</p>");
    expect(m.html).toContain("<p>Conta anterior: número 111.</p>");
    expect(m.html).toContain(
      "<p>Nenhuma cobrança nova vai para a conta nova. Veja a situação atual em Pagamento. As devoluções de pagamentos já feitos continuam saindo da conta anterior, enquanto ela tiver acesso.</p>",
    );
    expect(m.html).toContain(`<p>${FRASE_DESLIGADA}</p>`);
  });

  it("AC-H5. desligada: as linhas (com as aspas escapadas) e a frase de conferir no HTML", () => {
    const m = modeloContaMercadoPago(
      dados({ tipo: "desligada", autorNome: "Bruno Dono" }, { rotulo: null }),
    );
    expect(m.html).toContain(
      "<p>Bruno Dono desligou a conta do Mercado Pago da empresa Cervejaria Teste, em 05/01/2027 às 09:30.</p>",
    );
    expect(m.html).toContain("<p>Conta: número 222.</p>");
    expect(m.html).toContain(`<p>${SERVICOS_DESLIGADA}</p>`);
    expect(m.html).toContain(`<p>${FRASE_DESLIGADA}</p>`);
  });

  it("AC-H6. vai_parar com data: a linha da data e nenhuma 'Se não foi você' no HTML", () => {
    const m = modeloContaMercadoPago(dados({ tipo: "vai_parar", ate: "27/01/2027" }));
    expect(m.html).toContain(
      "<p>O Mercado Pago não renovou a ligação da conta da empresa Cervejaria Teste. O problema apareceu em 05/01/2027 às 09:30.</p>",
    );
    expect(m.html).toContain("<p>Conta: Maria Souza (m***@exemplo.com.br), número 222.</p>");
    expect(m.html).toContain(
      "<p>Ligue a conta de novo antes de 27/01/2027 para não parar de cobrar.</p>",
    );
    expect(m.html).not.toContain("Se não foi você");
  });

  it("AC-H7. parou: as linhas (com as aspas escapadas) e nenhuma 'Se não foi você' no HTML", () => {
    const m = modeloContaMercadoPago(dados({ tipo: "parou" }));
    expect(m.html).toContain(
      "<p>A conta do Mercado Pago da empresa Cervejaria Teste parou de cobrar. O problema apareceu em 05/01/2027 às 09:30.</p>",
    );
    expect(m.html).toContain("<p>Conta: Maria Souza (m***@exemplo.com.br), número 222.</p>");
    expect(m.html).toContain(`<p>${SERVICOS_PARADA}</p>`);
    expect(m.html).not.toContain("Se não foi você");
  });

  it("AC-H8. problema geral: a linha de abrir Pagamento no HTML e nenhuma 'Se não foi você'", () => {
    const m = modeloContaMercadoPago(dados({ tipo: "problema_geral" }, { rotulo: null }));
    expect(m.html).toContain(
      "<p>A ligação da empresa Cervejaria Teste com o Mercado Pago teve um problema. Ele apareceu em 05/01/2027 às 09:30.</p>",
    );
    expect(m.html).toContain("<p>Conta: número 222.</p>");
    expect(m.html).toContain("<p>Abra Pagamento no painel para ver a situação.</p>");
    expect(m.html).not.toContain("Se não foi você");
  });
});
