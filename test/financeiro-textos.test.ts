import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type {
  BalancoDoMes,
  LancamentoLido,
  MotivoDesfazer,
  MotivoLancar,
  ResumoDoMes,
} from "../src/db/financeiro.ts";
import { somarMeses } from "../src/dominio/financeiro.ts";
import { lerUuid } from "../src/dominio/uuid.ts";
import {
  agruparDoMes,
  anoDe,
  campoAnotacao,
  campoCategoria,
  campoData,
  campoDoMotivo,
  campoForma,
  campoOculto,
  campoValor,
  classeDaBarra,
  comparacao,
  dataDoVencimento,
  ehChaveSucesso,
  fraseDoMes,
  itensParaPagar,
  lerCategoriaDoCampo,
  lerDataDoCampo,
  lerDiaDoInicio,
  lerMesDaTela,
  lerValorDigitado,
  limitesDaData,
  MENSAGEM_DO_DESFAZER,
  MENSAGEM_DO_MOTIVO,
  maisOpcoes,
  mensagemDoMotivo,
  nomeDoMes,
  novoPedido,
  opcoesDeCategoria,
  opcoesDeMotivoDoDesfazer,
  opcoesDeOutroDia,
  passoDaTaxa,
  recusaCalma,
  rotuloDaOrigem,
  rotuloDoMotivoDoDesfazer,
  SUCESSOS,
  setasDeMes,
  statusDoMotivo,
  telaDaTaxa,
  textoDoSaldo,
  textoDoVencimento,
  valorDoCampoDeCategoria,
} from "../src/web/financeiro-comum.ts";
import { paginaNaoEncontrada } from "../src/web/layout.ts";
import {
  type AmbienteFinanceiroWeb,
  abrirAmbienteFinanceiroWeb,
  avisosDe,
  fecharAmbienteFinanceiroWeb,
  lancamentosDe,
  obter,
  opcaoMarcada,
  palavraProibidaEm,
  recomecarFinanceiroWeb,
  semearAtendimento,
  textoVisivel,
  valorDoCampo,
} from "./ajudantes/financeiro-web.ts";

/**
 * Fatia 2.5b-1, etapa 2: a parte de unidade dos textos e das funções puras do `financeiro-comum.ts`
 * (sem banco). O teste das PALAVRAS PROIBIDAS em todas as telas entra na etapa 4, sobre as telas
 * prontas; aqui se confere que os textos fixos da fundação já nascem limpos.
 */

const resumo = (o: Partial<ResumoDoMes> = {}): ResumoDoMes => ({
  entrouCentavos: 0,
  saiuCentavos: 0,
  sobrouCentavos: 0,
  retiradaCentavos: 0,
  ficouCentavos: 0,
  ...o,
});

describe("somarMeses (virada de ano)", () => {
  it("dezembro mais 1 é janeiro do ano seguinte, e janeiro menos 1 é dezembro", () => {
    expect(somarMeses("2026-12-01", 1)).toBe("2027-01-01");
    expect(somarMeses("2027-01-01", -1)).toBe("2026-12-01");
  });
});

describe("nomes de mês e ano", () => {
  it("anoDe lê o ano de um dia ou de um mês", () => {
    expect(anoDe("2026-12-17")).toBe(2026);
    expect(anoDe("2025-01")).toBe(2025);
  });

  it("nomeDoMes: sem o ano no ano atual, com o ano nos outros", () => {
    expect(nomeDoMes("2026-12", 2026)).toBe("dezembro");
    expect(nomeDoMes("2026-03-01", 2026)).toBe("março");
    expect(nomeDoMes("2027-03", 2026)).toBe("março de 2027");
    expect(nomeDoMes("2025-11", 2026)).toBe("novembro de 2025");
  });
});

describe("fraseDoMes", () => {
  it("sobrou: Em dezembro entrou, saiu e sobrou, com os números em fonte de número", () => {
    const f = fraseDoMes("2026-12", 100000, 60000, 40000, 2026);
    expect(textoVisivel(f.valor)).toBe(
      "Em dezembro entrou R$ 1.000,00, saiu R$ 600,00 e sobrou R$ 400,00.",
    );
    expect(f.valor).toContain('class="pn-hora"');
    expect(f.valor).not.toContain("pn-fin-faltou");
  });

  it("faltou: sem sinal solto, e a palavra fica em vermelho", () => {
    const f = fraseDoMes("2026-12", 100000, 130000, -30000, 2026);
    expect(textoVisivel(f.valor)).toBe(
      "Em dezembro entrou R$ 1.000,00, saiu R$ 1.300,00 e faltou R$ 300,00.",
    );
    expect(f.valor).toContain('<strong class="pn-fin-faltou">');
    expect(f.valor).not.toContain("−");
    expect(textoVisivel(f.valor)).not.toMatch(/-\s*R\$/);
  });

  it("sobrou zero com movimento: sobrou R$ 0,00", () => {
    expect(textoVisivel(fraseDoMes("2026-12", 5000, 5000, 0, 2026).valor)).toBe(
      "Em dezembro entrou R$ 50,00, saiu R$ 50,00 e sobrou R$ 0,00.",
    );
  });

  it("sem movimento", () => {
    expect(textoVisivel(fraseDoMes("2026-12", 0, 0, 0, 2026).valor)).toBe(
      "Em dezembro ainda não entrou nem saiu dinheiro.",
    );
  });

  it("de outro ano o mês leva o ano", () => {
    expect(textoVisivel(fraseDoMes("2025-12", 100, 0, 100, 2026).valor)).toBe(
      "Em dezembro de 2025 entrou R$ 1,00, saiu R$ 0,00 e sobrou R$ 1,00.",
    );
  });
});

describe("textoDoSaldo", () => {
  it("sobrou, faltou e zero", () => {
    expect(textoVisivel(textoDoSaldo(1000).valor)).toBe("sobrou R$ 10,00");
    expect(textoVisivel(textoDoSaldo(-1000).valor)).toBe("faltou R$ 10,00");
    expect(textoDoSaldo(-1000).valor).toContain("pn-fin-faltou");
    expect(textoVisivel(textoDoSaldo(0).valor)).toBe("sobrou R$ 0,00");
  });
});

describe("comparacao com o mês anterior", () => {
  it("a mais", () => {
    const linhas = comparacao(
      resumo({ entrouCentavos: 100000, sobrouCentavos: 50000 }),
      resumo({ entrouCentavos: 40000, sobrouCentavos: 20000 }),
      "novembro",
    );
    expect(linhas).toEqual([
      "Entrou R$ 600,00 a mais que em novembro.",
      "Sobrou R$ 300,00 a mais que em novembro.",
    ]);
  });

  it("a menos e o mesmo", () => {
    const linhas = comparacao(
      resumo({ entrouCentavos: 10000, sobrouCentavos: 5000 }),
      resumo({ entrouCentavos: 25000, sobrouCentavos: 5000 }),
      "novembro",
    );
    expect(linhas).toEqual([
      "Entrou R$ 150,00 a menos que em novembro.",
      "Sobrou o mesmo que em novembro.",
    ]);
    expect(
      comparacao(resumo({ entrouCentavos: 7 }), resumo({ entrouCentavos: 7 }), "outubro")[0],
    ).toBe("Entrou o mesmo que em outubro.");
  });

  it("sem nenhum movimento no mês anterior, não há o que comparar", () => {
    expect(comparacao(resumo({ entrouCentavos: 100 }), resumo(), "novembro")).toEqual([
      "Em novembro não há movimentos para comparar.",
    ]);
    // Só a retirada do dono já é movimento.
    expect(
      comparacao(resumo({ entrouCentavos: 100 }), resumo({ retiradaCentavos: 100 }), "novembro")
        .length,
    ).toBe(2);
  });
});

describe("classeDaBarra", () => {
  it("a maior é 20; o resto é proporcional (de 5 em 5 %), nunca menos que 1 se há valor", () => {
    expect(classeDaBarra(1000, 1000)).toBe("pn-fin-barra pn-fin-barra-20");
    expect(classeDaBarra(500, 1000)).toBe("pn-fin-barra pn-fin-barra-10");
    expect(classeDaBarra(950, 1000)).toBe("pn-fin-barra pn-fin-barra-19");
    expect(classeDaBarra(1, 100000)).toBe("pn-fin-barra pn-fin-barra-1");
    expect(classeDaBarra(0, 1000)).toBe("pn-fin-barra pn-fin-barra-0");
    expect(classeDaBarra(10, 0)).toBe("pn-fin-barra pn-fin-barra-0");
  });
});

describe("lerCategoriaDoCampo", () => {
  it("p:<chave> é pronta, c:<uuid> é do dono, o resto é nada", () => {
    expect(lerCategoriaDoCampo("p:aluguel")).toEqual({ padrao: "aluguel" });
    expect(lerCategoriaDoCampo("p:taxa_cartao")).toEqual({ padrao: "taxa_cartao" });
    const id = "0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d90";
    expect(lerCategoriaDoCampo(`c:${id}`)).toEqual({ id });
    expect(lerCategoriaDoCampo(`c:${id.toUpperCase()}`)).toEqual({ id });
    for (const ruim of [
      "p:inexistente",
      "c:abc",
      "aluguel",
      "",
      "P:aluguel",
      "p:",
      "x:aluguel",
      7,
      null,
      undefined,
    ]) {
      expect(lerCategoriaDoCampo(ruim), String(ruim)).toBeNull();
    }
  });

  it("valorDoCampoDeCategoria é o caminho de volta", () => {
    expect(valorDoCampoDeCategoria({ padrao: "aluguel" })).toBe("p:aluguel");
    expect(valorDoCampoDeCategoria({ id: "abc" })).toBe("c:abc");
  });
});

describe("opcoesDeCategoria", () => {
  const doDono = [
    {
      id: "0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d01",
      tipo: "saiu",
      nome: "Café da equipe",
      ativa: true,
    },
    { id: "0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d02", tipo: "saiu", nome: "Antiga", ativa: false },
    { id: "0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d03", tipo: "entrou", nome: "Aulas", ativa: true },
  ] as const;

  it("Entrou: as prontas de entrada, depois as do dono ativas de entrada", () => {
    expect(opcoesDeCategoria("entrou", doDono).map((o) => o.valor)).toEqual([
      "p:atendimentos",
      "p:venda_produtos",
      "p:outras_entradas",
      "c:0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d03",
    ]);
  });

  it("Saiu: prontas, depois as do dono ativas, e Taxa do cartão por último", () => {
    const o = opcoesDeCategoria("saiu", doDono);
    expect(o.at(-1)).toEqual({ valor: "p:taxa_cartao", texto: "Taxa do cartão" });
    const valores = o.map((x) => x.valor);
    expect(valores).toContain("c:0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d01");
    expect(valores).not.toContain("c:0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d02");
    expect(valores.indexOf("p:retirada_dono")).toBeLessThan(
      valores.indexOf("c:0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d01"),
    );
    expect(valores.filter((v) => v === "p:taxa_cartao")).toHaveLength(1);
  });
});

describe("pedaços de formulário", () => {
  it("campoValor: texto com teclado numérico, até 20 letras, erro e valor repovoados", () => {
    const h = campoValor({ valor: "80,5", erro: "Digite o valor." }).valor;
    expect(h).toContain('name="valor"');
    expect(h).toContain('inputmode="decimal"');
    expect(h).toContain('maxlength="20"');
    expect(h).toContain("Digite o valor.");
    expect(valorDoCampo(h, "valor")).toBe("80,5");
  });

  it("campoForma: as 5 formas, nenhuma marcada de saída; a escolhida volta marcada", () => {
    const vazio = campoForma({}).valor;
    for (const f of ["dinheiro", "pix", "cartao_debito", "cartao_credito", "boleto"]) {
      expect(vazio).toContain(`value="${f}"`);
    }
    expect(opcaoMarcada(vazio, "forma")).toBeNull();
    expect(opcaoMarcada(campoForma({ selecionado: "pix" }).valor, "forma")).toBe("pix");
    expect(textoVisivel(vazio)).toContain("Cartão de crédito");
  });

  it("campoCategoria: Saiu leva o aviso da taxa do cartão; Entrou não", () => {
    const saiu = campoCategoria({ tipo: "saiu", doDono: [] }).valor;
    expect(textoVisivel(saiu)).toContain(
      "A taxa das vendas no cartão já sai sozinha. Use só para acertar diferença.",
    );
    expect(saiu.lastIndexOf('value="p:taxa_cartao"')).toBeGreaterThan(
      saiu.indexOf('value="p:outras_saidas"'),
    );
    const entrou = campoCategoria({
      tipo: "entrou",
      doDono: [],
      selecionado: "p:atendimentos",
    }).valor;
    expect(textoVisivel(entrou)).not.toContain("taxa das vendas");
    expect(opcaoMarcada(entrou, "categoria")).toBe("p:atendimentos");
  });

  it("campoData: tipo data com mínimo e máximo, opcional, erro e valor escapados", () => {
    const h = campoData({
      ...limitesDaData("2026-12-17"),
      valor: '"><b>',
      erro: "Escolha uma data.",
    }).valor;
    expect(h).toContain('type="date"');
    expect(h).toContain('min="2025-12-16"');
    expect(h).toContain('max="2026-12-17"');
    expect(h).not.toContain(" required");
    expect(h).toContain('aria-invalid="true"');
    expect(h).not.toContain("<b>");
    expect(textoVisivel(h)).toContain("Deixe em branco para hoje.");
  });

  it("campoAnotacao: até 200 letras e opcional", () => {
    const h = campoAnotacao({ valor: "troco" }).valor;
    expect(h).toContain('maxlength="200"');
    expect(h).not.toContain(" required");
    expect(valorDoCampo(h, "anotacao")).toBe("troco");
  });

  it("campoOculto escapa o valor", () => {
    expect(campoOculto("dia", '2026"><x').valor).toBe(
      '<input type="hidden" name="dia" value="2026&quot;&gt;&lt;x">',
    );
  });

  it("maisOpcoes: fechado por padrão; aberto quando há erro dentro", () => {
    expect(maisOpcoes({ aberto: false, conteudo: campoOculto("a", "b") }).valor).toMatch(
      /<details class="pn-fin-mais">/,
    );
    const aberto = maisOpcoes({ aberto: true, conteudo: campoOculto("a", "b") }).valor;
    expect(aberto).toMatch(/<details class="pn-fin-mais" open>/);
    expect(textoVisivel(aberto)).toBe("Mais opções");
  });

  it("novoPedido gera um UUID válido a cada chamada", () => {
    const a = novoPedido();
    expect(lerUuid(a)).toBe(a);
    expect(novoPedido()).not.toBe(a);
  });

  it("limitesDaData: de hoje menos 366 dias até hoje", () => {
    expect(limitesDaData("2026-12-17")).toEqual({ min: "2025-12-16", max: "2026-12-17" });
  });
});

describe("leitura do que foi digitado", () => {
  it("lerValorDigitado: formatos aceitos viram centavos exatos", () => {
    const v = (t: string) => lerValorDigitado(t);
    expect(v("80")).toEqual({ ok: true, centavos: 8000 });
    expect(v("80,50")).toEqual({ ok: true, centavos: 8050 });
    expect(v("1.500")).toEqual({ ok: true, centavos: 150000 });
    expect(v("R$ 12,30")).toEqual({ ok: true, centavos: 1230 });
  });

  it("lerValorDigitado: cada recusa leva a mensagem aprovada", () => {
    const erro = (t: string) => {
      const r = lerValorDigitado(t);
      return r.ok ? null : r.erro;
    };
    expect(erro("")).toBe("Digite o valor, por exemplo 80,00.");
    expect(erro("80.50")).toBe("Escreva o valor com vírgula para os centavos, por exemplo 80,50.");
    expect(erro("-1")).toBe("O valor não pode ser negativo.");
    expect(erro("1.000.000,01")).toBe("O valor é alto demais. O máximo é R$ 1.000.000,00.");
    expect(erro("0")).toBe("Digite um valor maior que zero.");
    expect(erro("0,00")).toBe("Digite um valor maior que zero.");
  });

  it("lerDataDoCampo: vazio é 'sem data' (vale hoje); inválida é erro", () => {
    expect(lerDataDoCampo("")).toEqual({ ok: true });
    expect(lerDataDoCampo("   ")).toEqual({ ok: true });
    expect(lerDataDoCampo("2026-12-01")).toEqual({ ok: true, data: "2026-12-01" });
    for (const ruim of ["2026-02-30", "01/12/2026", "lixo", "2026-1-1"]) {
      expect(lerDataDoCampo(ruim).ok, ruim).toBe(false);
    }
  });
});

describe("passoDaTaxa", () => {
  const taxas = { debitoBp: 199, creditoBp: 399 };

  it("cartão com taxa e sem confirmação: conferir, com o valor da taxa", () => {
    expect(passoDaTaxa("", "cartao_credito", 10000, taxas)).toEqual({
      passo: "conferir",
      taxaCentavos: 399,
    });
    expect(passoDaTaxa("", "cartao_debito", 10000, taxas)).toEqual({
      passo: "conferir",
      taxaCentavos: 199,
    });
  });

  it("confirmar grava, corrigir volta ao formulário", () => {
    expect(passoDaTaxa("confirmar", "cartao_credito", 10000, taxas)).toEqual({ passo: "gravar" });
    expect(passoDaTaxa("corrigir", "cartao_credito", 10000, taxas)).toEqual({ passo: "corrigir" });
    expect(passoDaTaxa("corrigir", "pix", 10000, taxas)).toEqual({ passo: "corrigir" });
  });

  it("Pix, dinheiro e boleto, taxa em branco, taxa zero ou que arredonda a zero: grava direto", () => {
    expect(passoDaTaxa("", "pix", 10000, taxas)).toEqual({ passo: "gravar" });
    expect(passoDaTaxa("", "boleto", 10000, taxas)).toEqual({ passo: "gravar" });
    expect(passoDaTaxa("", "cartao_credito", 10000, { debitoBp: null, creditoBp: null })).toEqual({
      passo: "gravar",
    });
    expect(passoDaTaxa("", "cartao_credito", 10000, { debitoBp: 0, creditoBp: 0 })).toEqual({
      passo: "gravar",
    });
    expect(passoDaTaxa("", "cartao_credito", 1, { debitoBp: 1, creditoBp: 1 })).toEqual({
      passo: "gravar",
    });
    expect(passoDaTaxa("", "cartao_credito", 10000, null)).toEqual({ passo: "gravar" });
  });

  it("qualquer outro texto em acao não confirma nada", () => {
    expect(passoDaTaxa("sim", "cartao_credito", 10000, taxas).passo).toBe("conferir");
  });
});

describe("telaDaTaxa (conferência antes de gravar)", () => {
  const tela = telaDaTaxa({
    acao: "/painel/financeiro/entrou",
    csrf: "tok-csrf",
    valorCentavos: 8000,
    forma: "cartao_credito",
    taxaCentavos: 399,
    campos: { valor: "80,00", forma: "cartao_credito", anotacao: 'diz "oi" <b>', pedido: "p-1" },
  }).valor;

  it("diz quanto foi, quanto fica com a maquininha e quanto entra", () => {
    expect(textoVisivel(tela)).toContain(
      "Você recebeu R$ 80,00 no cartão de crédito. A maquininha fica com R$ 3,99. Para você, entra R$ 76,01.",
    );
  });

  it("um só formulário, com o CSRF, os campos escondidos (escapados) e os dois botões", () => {
    expect(tela.match(/<form /g)).toHaveLength(1);
    expect(tela).toContain('action="/painel/financeiro/entrou"');
    expect(tela).toContain('name="_csrf" value="tok-csrf"');
    expect(valorDoCampo(tela, "valor")).toBe("80,00");
    expect(valorDoCampo(tela, "anotacao")).toBe('diz "oi" <b>');
    expect(valorDoCampo(tela, "pedido")).toBe("p-1");
    expect(tela).not.toContain("<b>");
    expect(tela).toMatch(
      /<button type="submit" class="ax-botao" name="acao" value="confirmar">Confirmar<\/button>/,
    );
    expect(tela).toMatch(
      /<button type="submit" class="ax-botao linha" name="acao" value="corrigir">Corrigir<\/button>/,
    );
    expect(tela).not.toContain("<script");
  });
});

describe("textos fixos", () => {
  const motivos: readonly MotivoLancar[] = [
    "valor",
    "forma",
    "categoria",
    "data",
    "descricao",
    "nao_encontrado",
    "ja_recebido",
    "ja_pago",
    "agendamento_nao_confirmado",
    "agendamento_futuro",
    "agendamento_de_teste",
    "conta_cancelada",
    "conta_desativada",
    "conta_nao_comecou",
    "mes_adiantado",
    "antes_do_atendimento",
    "pedido",
    "ja_lancado",
  ];

  it("há uma mensagem para cada motivo do serviço, em português claro e sem palavra proibida", () => {
    expect(Object.keys(MENSAGEM_DO_MOTIVO).sort()).toEqual([...motivos].sort());
    for (const m of motivos) {
      const texto = MENSAGEM_DO_MOTIVO[m];
      expect(texto.length, m).toBeGreaterThan(10);
      expect(palavraProibidaEm(texto), `${m}: ${texto}`).toBeNull();
      expect(mensagemDoMotivo(m)).toBe(texto);
    }
    const desfazer: readonly MotivoDesfazer[] = [
      "nao_encontrado",
      "ja_desfeito",
      "e_um_desfazer",
      "desfaca_a_entrada",
      "descricao",
    ];
    expect(Object.keys(MENSAGEM_DO_DESFAZER).sort()).toEqual([...desfazer].sort());
    for (const m of desfazer) {
      expect(palavraProibidaEm(MENSAGEM_DO_DESFAZER[m]), m).toBeNull();
    }
    expect(MENSAGEM_DO_DESFAZER.desfaca_a_entrada).toBe(
      "A taxa da maquininha é desfeita junto com a entrada.",
    );
  });

  it("as mensagens aprovadas do 'Paguei' e do 'Recebido'", () => {
    expect(mensagemDoMotivo("conta_desativada")).toBe(
      "Você parou de cobrar esta conta. Para pagar, ative de novo em Ajustes.",
    );
    expect(mensagemDoMotivo("mes_adiantado")).toBe(
      "Só dá para pagar esta conta até o mês que vem.",
    );
    expect(mensagemDoMotivo("conta_nao_comecou", { inicioMes: "2026-03-01", anoAtual: 2026 })).toBe(
      "Esta conta só começa em março.",
    );
    expect(mensagemDoMotivo("conta_nao_comecou", { inicioMes: "2027-03-01", anoAtual: 2026 })).toBe(
      "Esta conta só começa em março de 2027.",
    );
    expect(mensagemDoMotivo("antes_do_atendimento", { diaDoAtendimento: "2026-12-15" })).toBe(
      "O dia do recebimento não pode ser antes do dia do atendimento (15/12).",
    );
    expect(palavraProibidaEm(mensagemDoMotivo("antes_do_atendimento"))).toBeNull();
    expect(palavraProibidaEm(mensagemDoMotivo("conta_nao_comecou"))).toBeNull();
  });

  it("statusDoMotivo e campoDoMotivo: erro de campo é 400, não achado é 404, o resto é 409", () => {
    for (const m of ["valor", "forma", "categoria", "data", "descricao", "pedido"] as const) {
      expect(statusDoMotivo(m), m).toBe(400);
    }
    expect(statusDoMotivo("nao_encontrado")).toBe(404);
    for (const m of [
      "ja_recebido",
      "agendamento_futuro",
      "conta_desativada",
      "antes_do_atendimento",
    ] as const) {
      expect(statusDoMotivo(m), m).toBe(409);
    }
    expect(campoDoMotivo("valor")).toBe("valor");
    expect(campoDoMotivo("descricao")).toBe("anotacao");
    expect(campoDoMotivo("data")).toBe("data");
    expect(campoDoMotivo("antes_do_atendimento")).toBe("data");
    expect(campoDoMotivo("ja_pago")).toBeNull();
  });

  it("recusaCalma: toque duplo vira aviso informativo com a chave certa", () => {
    expect(recusaCalma("ja_recebido")).toBe("ja_recebido");
    expect(recusaCalma("ja_pago")).toBe("ja_pago");
    expect(recusaCalma("ja_lancado")).toBe("repetido");
    expect(recusaCalma("ja_desfeito")).toBe("ja_desfeito");
    expect(recusaCalma("valor")).toBeNull();
    expect(recusaCalma("conta_cancelada")).toBeNull();
  });

  it("SUCESSOS: chaves fixas, mensagens sem palavra proibida", () => {
    for (const chave of [
      "entrou",
      "entrou_com_taxa",
      "saiu",
      "repetido",
      "recebido",
      "recebido_com_taxa",
      "ja_recebido",
      "pago",
      "ja_pago",
      "desfeito",
      "ja_desfeito",
    ]) {
      expect(ehChaveSucesso(chave), chave).toBe(true);
    }
    for (const [chave, texto] of Object.entries(SUCESSOS)) {
      expect(palavraProibidaEm(texto), chave).toBeNull();
    }
    expect(SUCESSOS.entrou_com_taxa).toBe(
      "Pronto. A entrada foi guardada, e a taxa da maquininha também, como saída.",
    );
    expect(SUCESSOS.repetido).toBe("Pronto. Você tocou duas vezes, mas foi guardado uma vez só.");
    for (const ruim of ["", "x", "toString", "__proto__", "constructor", 1, null, undefined]) {
      expect(ehChaveSucesso(ruim), String(ruim)).toBe(false);
    }
  });

  it("rotuloDaOrigem", () => {
    expect(rotuloDaOrigem("atendimento")).toBe("Recebido do atendimento");
    expect(rotuloDaOrigem("conta_fixa")).toBe("Conta fixa");
    expect(rotuloDaOrigem("conta_avulsa")).toBe("Conta para pagar");
    expect(rotuloDaOrigem("taxa_cartao")).toBe("Taxa da maquininha");
    expect(rotuloDaOrigem("manual")).toBe("Lançado por você");
    expect(rotuloDaOrigem("outra")).toBe("");
  });
});

describe("motivo do desfazer", () => {
  it("só os três motivos prontos; cliente_nao_pagou só em entrada; o resto vira nada", () => {
    expect(rotuloDoMotivoDoDesfazer("lancei_errado", "entrou")).toBe("Lancei errado");
    expect(rotuloDoMotivoDoDesfazer("valor_errado", "saiu")).toBe("Valor errado");
    expect(rotuloDoMotivoDoDesfazer("cliente_nao_pagou", "entrou")).toBe("Cliente não pagou");
    expect(rotuloDoMotivoDoDesfazer("cliente_nao_pagou", "saiu")).toBeNull();
    for (const ruim of ["", "outro", "toString", 5, null, undefined]) {
      expect(rotuloDoMotivoDoDesfazer(ruim, "entrou"), String(ruim)).toBeNull();
    }
    expect(opcoesDeMotivoDoDesfazer("entrou").map((o) => o.valor)).toEqual([
      "lancei_errado",
      "valor_errado",
      "cliente_nao_pagou",
    ]);
    expect(opcoesDeMotivoDoDesfazer("saiu").map((o) => o.valor)).toEqual([
      "lancei_errado",
      "valor_errado",
    ]);
  });
});

describe("contas para pagar", () => {
  it("dataDoVencimento: dia 31 em mês curto vale o último dia", () => {
    expect(dataDoVencimento("2026-02", 31)).toBe("2026-02-28");
    expect(dataDoVencimento("2028-02", 31)).toBe("2028-02-29");
    expect(dataDoVencimento("2026-04", 31)).toBe("2026-04-30");
    expect(dataDoVencimento("2026-12", 5)).toBe("2026-12-05");
  });

  it("textoDoVencimento: venceu/vence, dia ou dia e mês", () => {
    const hoje = "2026-12-17";
    expect(textoDoVencimento("2026-12-10", hoje)).toBe("venceu dia 10");
    expect(textoDoVencimento("2026-11-20", hoje)).toBe("venceu em 20/11");
    expect(textoDoVencimento("2026-12-28", hoje)).toBe("vence dia 28");
    expect(textoDoVencimento("2027-01-05", hoje)).toBe("vence em 05/01");
    expect(textoDoVencimento("2026-12-17", hoje)).toBe("vence hoje");
  });

  it("itensParaPagar junta fixas e contas avulsas, por data e depois por nome", () => {
    const b: Pick<BalancoDoMes, "mes" | "fixas" | "contasParaPagar"> = {
      mes: "2026-12",
      fixas: {
        pagas: [],
        porPagar: [
          { contaFixaId: "f1", nome: "Luz", vencimentoDia: 10, valorAproximadoCentavos: 18000 },
          { contaFixaId: "f2", nome: "Internet", vencimentoDia: 28, valorAproximadoCentavos: null },
        ],
      },
      contasParaPagar: [
        {
          id: "c1",
          descricao: "Conserto",
          categoria: { chave: "outras_saidas", rotulo: "Outras saídas" },
          valorCentavos: 20000,
          vencimento: "2026-11-20",
          atrasada: true,
        },
        {
          id: "c2",
          descricao: "Ar",
          categoria: { chave: "outras_saidas", rotulo: "Outras saídas" },
          valorCentavos: 9000,
          vencimento: "2026-12-10",
          atrasada: true,
        },
      ],
    };
    const itens = itensParaPagar(b, "2026-12-17");
    expect(itens.map((i) => [i.tipo, i.nome, i.data, i.vencimento, i.valorCentavos])).toEqual([
      ["conta", "Conserto", "2026-11-20", "venceu em 20/11", 20000],
      ["conta", "Ar", "2026-12-10", "venceu dia 10", 9000],
      ["fixa", "Luz", "2026-12-10", "venceu dia 10", 18000],
      ["fixa", "Internet", "2026-12-28", "vence dia 28", null],
    ]);
    expect(itens.map((i) => i.href)).toEqual([
      "/painel/financeiro/pagar/conta/c1",
      "/painel/financeiro/pagar/conta/c2",
      "/painel/financeiro/pagar/fixa/f1?mes=2026-12&volta=inicio",
      "/painel/financeiro/pagar/fixa/f2?mes=2026-12&volta=inicio",
    ]);
    expect(
      itensParaPagar(
        { ...b, fixas: { pagas: [], porPagar: [] }, contasParaPagar: [] },
        "2026-12-17",
      ),
    ).toEqual([]);
  });
});

describe("dia e mês da tela", () => {
  it("lerDiaDoInicio: de hoje menos 7 até hoje; o resto é nada", () => {
    const hoje = "2026-12-17";
    expect(lerDiaDoInicio("2026-12-17", hoje)).toBe("2026-12-17");
    expect(lerDiaDoInicio("2026-12-10", hoje)).toBe("2026-12-10");
    for (const ruim of ["2026-12-09", "2026-12-18", "lixo", "", "2026-02-30"]) {
      expect(lerDiaDoInicio(ruim, hoje), ruim).toBeNull();
    }
  });

  it("opcoesDeOutroDia: hoje, ontem e os outros com o dia da semana", () => {
    const o = opcoesDeOutroDia("2026-12-17");
    expect(o).toHaveLength(8);
    expect(o[0]).toEqual({ valor: "2026-12-17", texto: "Hoje" });
    expect(o[1]).toEqual({ valor: "2026-12-16", texto: "Ontem" });
    expect(o[2]).toEqual({ valor: "2026-12-15", texto: "15/12 (terça-feira)" });
    expect(o[7]?.valor).toBe("2026-12-10");
  });

  it("lerMesDaTela: AAAA-MM de no máximo o mês atual", () => {
    expect(lerMesDaTela("2026-12", "2026-12")).toBe("2026-12");
    expect(lerMesDaTela("2026-11", "2026-12")).toBe("2026-11");
    for (const ruim of ["2027-01", "2026-13", "lixo", "", "2026-12-01"]) {
      expect(lerMesDaTela(ruim, "2026-12"), ruim).toBeNull();
    }
  });

  it("setasDeMes: anterior sempre; seguinte só até o mês atual", () => {
    const passado = setasDeMes({
      mes: "2026-11",
      mesAtual: "2026-12",
      anoAtual: 2026,
      caminho: "/painel/financeiro/mes",
    }).valor;
    expect(textoVisivel(passado)).toBe("← outubro dezembro →");
    expect(passado).toContain('href="/painel/financeiro/mes?mes=2026-10"');
    expect(passado).toContain('href="/painel/financeiro/mes?mes=2026-12"');
    const atual = setasDeMes({
      mes: "2026-12",
      mesAtual: "2026-12",
      anoAtual: 2026,
      caminho: "/painel/financeiro/mes",
    }).valor;
    expect(textoVisivel(atual)).toBe("← novembro");
    const janeiro = setasDeMes({
      mes: "2027-01",
      mesAtual: "2027-01",
      anoAtual: 2027,
      caminho: "/x",
    }).valor;
    expect(textoVisivel(janeiro)).toBe("← dezembro de 2026");
    expect(janeiro).toContain("mes=2026-12");
  });
});

describe("agruparDoMes", () => {
  const FUSO = "America/Sao_Paulo";
  let seq = 0;
  const linha = (o: Partial<LancamentoLido> & Pick<LancamentoLido, "id">): LancamentoLido => ({
    tipo: "entrou",
    valorCentavos: 10000,
    data: "2026-12-12",
    forma: "pix",
    categoria: { chave: "outras_entradas", rotulo: "Outras entradas" },
    descricao: null,
    origem: "manual",
    estado: "normal",
    estornoDe: null,
    agendamentoId: null,
    contaFixaId: null,
    referenciaMes: null,
    contaAvulsaId: null,
    taxaDe: null,
    taxaBp: null,
    autorId: "conta",
    criadoEm: new Date(Date.UTC(2026, 11, 12, 15, 0, seq++)),
    ...o,
  });

  it("estorno não vira item; a taxa fica sob a entrada; o desfeito leva dia e motivo", () => {
    const linhas: LancamentoLido[] = [
      // Do serviço: data desc, id desc.
      linha({ id: "s1", tipo: "saiu", data: "2026-12-14", valorCentavos: 500 }),
      linha({ id: "e2", data: "2026-12-13", forma: "cartao_credito" }),
      linha({
        id: "t2",
        tipo: "saiu",
        data: "2026-12-13",
        origem: "taxa_cartao",
        taxaDe: "e2",
        taxaBp: 399,
        valorCentavos: 399,
        forma: "cartao_credito",
        categoria: { chave: "taxa_cartao", rotulo: "Taxa do cartão" },
      }),
      linha({
        id: "x1",
        estornoDe: "e1",
        estado: "desfazer",
        data: "2026-12-12",
        descricao: "Valor errado",
        criadoEm: new Date("2026-12-15T15:00:00Z"),
      }),
      linha({
        id: "xt1",
        estornoDe: "t1",
        estado: "desfazer",
        tipo: "saiu",
        origem: "taxa_cartao",
        taxaDe: "e1",
        data: "2026-12-12",
      }),
      linha({ id: "e1", data: "2026-12-12", estado: "desfeito", forma: "cartao_debito" }),
      linha({
        id: "t1",
        tipo: "saiu",
        data: "2026-12-12",
        estado: "desfeito",
        origem: "taxa_cartao",
        taxaDe: "e1",
        taxaBp: 199,
        valorCentavos: 199,
        forma: "cartao_debito",
      }),
    ];
    const itens = agruparDoMes(linhas, FUSO);
    expect(itens.map((i) => i.movimento.id)).toEqual(["s1", "e2", "e1"]);

    const [s1, e2, e1] = itens;
    expect(s1).toMatchObject({
      desfeito: false,
      taxa: null,
      podeDesfazer: true,
      desfeitoEm: null,
      motivo: null,
    });
    expect(e2?.taxa?.lancamento.id).toBe("t2");
    expect(e2).toMatchObject({ desfeito: false, podeDesfazer: true });
    expect(e2?.taxa?.desfeita).toBe(false);
    expect(e1).toMatchObject({
      desfeito: true,
      podeDesfazer: false,
      desfeitoEm: "2026-12-15",
      motivo: "Valor errado",
    });
    expect(e1?.taxa).toMatchObject({ desfeita: true });
    expect(e1?.taxa?.lancamento.id).toBe("t1");
  });

  it("o dia do desfazer é o do fuso da empresa, não o de UTC", () => {
    const linhas = [
      linha({
        id: "x1",
        estornoDe: "e1",
        estado: "desfazer",
        criadoEm: new Date("2026-12-16T01:30:00Z"),
      }),
      linha({ id: "e1", estado: "desfeito" }),
    ];
    expect(agruparDoMes(linhas, FUSO)[0]?.desfeitoEm).toBe("2026-12-15");
    expect(agruparDoMes(linhas, "UTC")[0]?.desfeitoEm).toBe("2026-12-16");
  });

  it("taxa sem a entrada na lista continua aparecendo, sem botão de desfazer", () => {
    const itens = agruparDoMes(
      [
        linha({
          id: "t9",
          tipo: "saiu",
          origem: "taxa_cartao",
          taxaDe: "sumiu",
          taxaBp: 100,
          valorCentavos: 10,
        }),
      ],
      FUSO,
    );
    expect(itens).toHaveLength(1);
    expect(itens[0]).toMatchObject({ podeDesfazer: false, taxa: null });
  });

  it("lista vazia, lista vazia", () => {
    expect(agruparDoMes([], FUSO)).toEqual([]);
  });
});

describe("ajudante de teste das telas (financeiro-web.ts)", () => {
  let f: AmbienteFinanceiroWeb;
  beforeAll(async () => {
    f = await abrirAmbienteFinanceiroWeb();
  });
  afterAll(async () => {
    await fecharAmbienteFinanceiroWeb(f);
  });
  beforeEach(async () => {
    await recomecarFinanceiroWeb(f);
  });

  it("o dono entra, vê o link Financeiro no menu e abre a tela sem script nem estilo inline", async () => {
    const s = await f.entrarComoDono();
    const r = await obter(s, "/painel/financeiro");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('<a class="ax-cab-link" href="/painel/financeiro">Financeiro</a>');
    expect(r.body).not.toContain("<script");
    expect(r.body).not.toContain(' style="');
  });

  it("o administrador atuando abre; o funcionário recebe o 404 do sistema", async () => {
    const { s } = await f.entrarComoAdmin();
    expect((await obter(s, "/painel/financeiro")).statusCode).toBe(200);
    const func = await f.entrarComoFuncionario();
    const r = await obter(func, "/painel/financeiro");
    expect(r.statusCode).toBe(404);
    expect(r.body).toBe(paginaNaoEncontrada());
  });

  it("semear pelo serviço com a conta real do dono; a outra empresa não vê nada", async () => {
    const quem = f.quem();
    expect(quem.contaId).toBe(f.mundo().contaDonoA);
    const r = await f.fin.lancar(quem, {
      tipo: "entrou",
      valorCentavos: 1000,
      forma: "pix",
      categoria: { padrao: "outras_entradas" },
    });
    expect(r.ok).toBe(true);
    const ag = await semearAtendimento(f.w.db, f.cenario());
    expect((await f.fin.atendimentosDoDia(quem)).map((a) => a.agendamentoId)).toEqual([ag]);
    const [l] = await lancamentosDe(f.w.db, f.empresaA());
    expect(l?.autor_id).toBe(f.mundo().contaDonoA);
    expect(await lancamentosDe(f.w.db, f.empresaB())).toEqual([]);
    expect((await f.fin.balancoDoMes(f.quemB())).entrouCentavos).toBe(0);
  });

  it("textoVisivel e avisosDe leem a página como a pessoa lê", () => {
    const pagina =
      '<html><head><title>X · Axiordos</title></head><body><div class="ax-aviso ok" role="status">Pronto &amp; feito.</div><p>R$ <span>8,00</span> <strong>ok</strong></p><script>1</script></body></html>';
    expect(textoVisivel(pagina)).toBe("Pronto & feito. R$ 8,00 ok");
    expect(avisosDe(pagina)).toEqual([{ classe: "ok", texto: "Pronto & feito." }]);
  });

  it("palavraProibidaEm pega contabilês e código interno, e deixa 'cartão de crédito'", () => {
    expect(palavraProibidaEm("Cartão de crédito e cartão de débito")).toBeNull();
    for (const ruim of [
      "Seu lançamento",
      "estorno",
      "Categoria",
      "crédito",
      "DRE",
      "ja_recebido",
      "foo_bar",
    ]) {
      expect(palavraProibidaEm(ruim), ruim).not.toBeNull();
    }
  });
});
