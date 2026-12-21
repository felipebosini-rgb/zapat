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
  MENSAGEM_DA_CONTA,
  MENSAGEM_DA_CONTA_FIXA,
  MENSAGEM_DO_DESFAZER,
  MENSAGEM_DO_MOTIVO,
  MENSAGEM_DO_TIPO,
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
  diaDeHoje,
  fecharAmbienteFinanceiroWeb,
  lancamentosDe,
  mesDe,
  obter,
  opcaoMarcada,
  palavraProibidaEm,
  postarLogado,
  recomecarFinanceiroWeb,
  semearAtendimento,
  semearCategoria,
  semearContaAvulsa,
  semearContaFixa,
  textoVisivel,
  valorDoCampo,
} from "./ajudantes/financeiro-web.ts";
import type { ServidorDeTeste } from "./ajudantes/web.ts";

/**
 * Fatia 2.5b-1, etapa 2: a parte de unidade dos textos e das funções puras do `financeiro-comum.ts`
 * (sem banco), mais, no fim do arquivo, a etapa 4: a varredura das PALAVRAS PROIBIDAS sobre todas as
 * telas prontas, com banco e dados semeados (contabilês, código interno, `<script`, `style="`).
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

// ---------------------------------------------------------------------------------------------
// Etapa 4: a varredura das palavras proibidas sobre TODAS as telas do financeiro (com banco)
// ---------------------------------------------------------------------------------------------

interface PaginaVista {
  readonly nome: string;
  readonly status: number;
  readonly corpo: string;
}

/** Os textos que a pessoa também lê fora do corpo: título da aba, `aria-label`, `title` e `placeholder`. */
function textosAlemDoCorpo(corpo: string): string {
  const partes: string[] = [];
  const titulo = /<title>([\s\S]*?)<\/title>/i.exec(corpo)?.[1];
  if (titulo !== undefined) {
    partes.push(titulo);
  }
  for (const m of corpo.matchAll(/\s(?:aria-label|title|placeholder)="([^"]*)"/gi)) {
    partes.push(m[1] ?? "");
  }
  return textoVisivel(partes.join(" . "));
}

/** Falha dizendo QUAL tela tem o quê: palavra proibida, `<script`, `style="` ou texto técnico de erro. */
function exigirTelasLimpas(paginas: readonly PaginaVista[]): void {
  expect(paginas.length).toBeGreaterThan(0);
  for (const p of paginas) {
    const onde = `${p.nome} (HTTP ${p.status})`;
    expect(p.corpo, `${onde}: <script`).not.toContain("<script");
    expect(p.corpo, `${onde}: style=`).not.toContain('style="');
    const palavra = palavraProibidaEm(textoVisivel(p.corpo));
    expect(palavra, `${onde}: palavra proibida no texto da tela`).toBeNull();
    const fora = palavraProibidaEm(textosAlemDoCorpo(p.corpo));
    expect(fora, `${onde}: palavra proibida no título ou nos rótulos`).toBeNull();
    expect(p.corpo, `${onde}: texto técnico de erro`).not.toMatch(
      /violates|constraint|SQLSTATE|pg_|stack|undefined|\[object Object\]/i,
    );
  }
}

describe("etapa 4: palavras proibidas em todas as telas (com banco)", () => {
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

  const INICIO = "/painel/financeiro";
  const ENTROU = `${INICIO}/entrou`;
  const SAIU = `${INICIO}/saiu`;
  const MES = `${INICIO}/mes`;
  const RESULTADO = `${INICIO}/resultado`;
  const UUID_QUALQUER = "0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d99";

  /** Visita a tela, segue os redirecionamentos (PRG) e guarda a página final com o nome dado. */
  function visitante(s: ServidorDeTeste, vistas: PaginaVista[]) {
    const guardar = (nome: string, r: { statusCode: number; body: string }): PaginaVista => {
      const p = { nome, status: r.statusCode, corpo: r.body };
      vistas.push(p);
      return p;
    };
    const seguir = async (
      nome: string,
      r: Awaited<ReturnType<typeof obter>>,
    ): Promise<PaginaVista> => {
      let atual = r;
      for (let i = 0; i < 3 && atual.statusCode >= 300 && atual.statusCode < 400; i++) {
        atual = await obter(s, String(atual.headers.location));
      }
      return guardar(nome, atual);
    };
    return {
      /** GET, seguindo redirecionamentos. `status` e `texto` provam que é a tela certa. */
      async ver(nome: string, caminho: string, esperado: { status?: number; texto: string }) {
        const p = await seguir(nome, await obter(s, caminho));
        expect(p.status, `${nome}: status`).toBe(esperado.status ?? 200);
        expect(textoVisivel(p.corpo), `${nome}: texto`).toContain(esperado.texto);
        return p;
      },
      /** POST logado, seguindo o 303 (se houver). */
      async enviar(
        nome: string,
        caminho: string,
        campos: Record<string, string>,
        esperado: { status?: number; texto: string },
      ) {
        const p = await seguir(nome, await postarLogado(s, caminho, campos));
        expect(p.status, `${nome}: status`).toBe(esperado.status ?? 200);
        expect(textoVisivel(p.corpo), `${nome}: texto`).toContain(esperado.texto);
        return p;
      },
    };
  }

  /** Dados fictícios variados: dá a cada tela o que ela mostra quando está cheia. */
  async function semear() {
    const quem = f.quem();
    const db = f.w.db;
    const empresa = f.empresaA();
    await f.cad.salvarTaxas(quem, { debitoBp: 199, creditoBp: 499 });
    await semearCategoria(db, empresa, { tipo: "saiu", nome: "Café da equipe" });
    await semearCategoria(db, empresa, { tipo: "entrou", nome: "Aulas particulares" });

    const lancar = async (o: Parameters<typeof f.fin.lancar>[1]): Promise<string> => {
      const r = await f.fin.lancar(quem, o);
      if (!r.ok) {
        throw new Error(`semear falhou: ${r.motivo}`);
      }
      return r.lancamentoId;
    };
    const anterior = `${mesDe(-1)}-15`;
    const entradaSimples = await lancar({
      tipo: "entrou",
      valorCentavos: 8000,
      forma: "pix",
      categoria: { padrao: "venda_produtos" },
      descricao: "Shampoo <b>e</b> condicionador & cia",
    });
    const entradaComTaxa = await lancar({
      tipo: "entrou",
      valorCentavos: 15000,
      forma: "cartao_credito",
      categoria: { padrao: "atendimentos" },
    });
    const entradaDesfeita = await lancar({
      tipo: "entrou",
      valorCentavos: 4200,
      forma: "cartao_debito",
      categoria: { padrao: "atendimentos" },
    });
    expect((await f.fin.desfazer(quem, entradaDesfeita, "Valor errado")).ok).toBe(true);
    const saida = await lancar({
      tipo: "saiu",
      valorCentavos: 12000,
      forma: "dinheiro",
      categoria: { padrao: "retirada_dono" },
    });
    await lancar({
      tipo: "saiu",
      valorCentavos: 3500,
      forma: "pix",
      categoria: { padrao: "outras_saidas" },
      descricao: "Café da manhã",
    });
    const entradaDoMesPassado = await lancar({
      tipo: "entrou",
      valorCentavos: 30000,
      forma: "pix",
      categoria: { padrao: "atendimentos" },
      data: anterior,
    });
    await lancar({
      tipo: "saiu",
      valorCentavos: 9000,
      forma: "pix",
      categoria: { padrao: "outras_saidas" },
      data: anterior,
    });

    const atendimentoDeHoje = await semearAtendimento(db, f.cenario(), {
      ini: "10:00",
      fim: "10:30",
      preco: 8000,
      cliente: "Maria da Silva",
    });
    const atendimentoDeHojeJaRecebido = await semearAtendimento(db, f.cenario(), {
      ini: "11:00",
      fim: "11:30",
      preco: 5000,
      cliente: "João Souza",
    });
    expect(
      (
        await f.fin.receberAtendimento(quem, {
          agendamentoId: atendimentoDeHojeJaRecebido,
          forma: "pix",
        })
      ).ok,
    ).toBe(true);
    const atendimentoDeOntem = await semearAtendimento(db, f.cenario(), {
      dia: diaDeHoje(-1),
      ini: "15:00",
      fim: "15:30",
      preco: 6000,
      cliente: "Ana Lima",
    });

    const fixaLuz = await semearContaFixa(db, empresa, {
      nome: "Conta de luz",
      dia: 10,
      valorAproximado: 18000,
    });
    const fixaInternet = await semearContaFixa(db, empresa, {
      nome: "Internet",
      dia: 28,
      valorAproximado: null,
      categoriaPadrao: "luz_agua_internet",
    });
    const fixaPaga = await semearContaFixa(db, empresa, { nome: "Aluguel da sala", dia: 5 });
    expect(
      (
        await f.fin.pagarContaFixa(quem, {
          contaFixaId: fixaPaga,
          mes: mesDe(0),
          valorCentavos: 150000,
          forma: "pix",
        })
      ).ok,
    ).toBe(true);
    const fixaParada = await semearContaFixa(db, empresa, { nome: "Revista antiga", ativa: false });
    const fixaFutura = await semearContaFixa(db, empresa, {
      nome: "Seguro novo",
      inicioMes: `${mesDe(1)}-01`,
    });
    const contaVencida = await semearContaAvulsa(db, empresa, {
      descricao: "Conserto do ar",
      valor: 20000,
      vencimento: diaDeHoje(-3),
    });
    const contaAVencer = await semearContaAvulsa(db, empresa, {
      descricao: "Material de limpeza",
      valor: 7500,
      vencimento: diaDeHoje(9),
    });
    const contaCancelada = await semearContaAvulsa(db, empresa, {
      descricao: "Reforma cancelada",
      cancelada: true,
    });
    const contaPaga = await semearContaAvulsa(db, empresa, { descricao: "Vidraceiro" });
    expect(
      (
        await f.fin.pagarContaAvulsa(quem, {
          contaId: contaPaga,
          valorCentavos: 20000,
          forma: "pix",
        })
      ).ok,
    ).toBe(true);

    const linhas = await lancamentosDe(db, empresa);
    const idDaTaxa = linhas.find(
      (l) => l.origem === "taxa_cartao" && l.taxa_de === entradaComTaxa,
    )?.id;
    if (idDaTaxa === undefined) {
      throw new Error("a entrada no cartão de crédito devia ter gerado a taxa");
    }
    const idDoEstorno = linhas.find((l) => l.estorno_de === entradaDesfeita)?.id;
    if (idDoEstorno === undefined) {
      throw new Error("a entrada desfeita devia ter o desfazer gravado");
    }
    return {
      entradaSimples,
      entradaComTaxa,
      entradaDesfeita,
      entradaDoMesPassado,
      saida,
      idDaTaxa,
      idDoEstorno,
      atendimentoDeHoje,
      atendimentoDeHojeJaRecebido,
      atendimentoDeOntem,
      fixaLuz,
      fixaInternet,
      fixaPaga,
      fixaParada,
      fixaFutura,
      contaVencida,
      contaAVencer,
      contaCancelada,
      contaPaga,
    };
  }

  const pedidoNovo = (): string => novoPedido();

  it("início com dados, 'ver outro dia', o aviso de ontem e cada aviso de sucesso", async () => {
    const d = await semear();
    const vistas: PaginaVista[] = [];
    const v = visitante(await f.entrarComoDono(), vistas);
    const inicio = await v.ver("início", INICIO, { texto: "Em " });
    const texto = textoVisivel(inicio.corpo);
    // O que a tela promete: frase, atendimentos, aviso de ontem e contas para pagar.
    expect(texto).toContain("entrou");
    expect(texto).toContain("Maria da Silva");
    expect(texto).toContain("Para pagar este mês");
    expect(avisosDe(inicio.corpo).some((a) => a.texto.includes("Ver ontem"))).toBe(true);
    await v.ver("início de ontem", `${INICIO}?dia=${diaDeHoje(-1)}`, { texto: "Ana Lima" });
    await v.ver("início, dia fora do limite (volta ao início)", `${INICIO}?dia=1999-01-01`, {
      texto: "Em ",
    });
    for (const chave of Object.keys(SUCESSOS)) {
      await v.ver(`início com aviso ${chave}`, `${INICIO}?ok=${chave}`, {
        texto: SUCESSOS[chave as keyof typeof SUCESSOS],
      });
    }
    await v.ver("início com aviso desconhecido", `${INICIO}?ok=sem_acesso`, { texto: "Em " });
    expect(d.atendimentoDeHoje).not.toBe("");
    exigirTelasLimpas(vistas);
  });

  it("Entrou e Saiu: formulários, erros, conferência da taxa, Corrigir, gravação e toque duplo", async () => {
    await semear();
    const vistas: PaginaVista[] = [];
    const s = await f.entrarComoDono();
    const v = visitante(s, vistas);
    await v.ver("Entrou dinheiro", ENTROU, { texto: "Entrou dinheiro" });
    await v.ver("Saiu dinheiro", SAIU, { texto: "Saiu dinheiro" });

    const base = { valor: "80,00", forma: "pix", categoria: "p:atendimentos" };
    await v.enviar(
      "Entrou: valor e data errados",
      ENTROU,
      { ...base, valor: "0", data: "x", pedido: pedidoNovo() },
      { status: 400, texto: "Digite um valor maior que zero." },
    );
    await v.enviar(
      "Entrou: sem a forma",
      ENTROU,
      { ...base, forma: "", pedido: pedidoNovo() },
      { status: 400, texto: "Escolha como foi:" },
    );
    await v.enviar(
      "Entrou: sem o pedido (erro geral)",
      ENTROU,
      { ...base, pedido: "" },
      { status: 400, texto: "" },
    );
    await v.enviar(
      "Saiu: do que é uma entrada",
      SAIU,
      { ...base, categoria: "p:atendimentos", pedido: pedidoNovo() },
      { status: 400, texto: "" },
    );
    const noCredito = { ...base, valor: "100,00", forma: "cartao_credito" };
    const pedido = pedidoNovo();
    const conferencia = await v.enviar(
      "Entrou: conferência da taxa",
      ENTROU,
      { ...noCredito, pedido },
      { texto: "A maquininha fica com R$ 4,99." },
    );
    expect(conferencia.corpo).toContain('name="acao" value="confirmar"');
    await v.enviar(
      "Entrou: Corrigir volta ao formulário",
      ENTROU,
      { ...noCredito, pedido, acao: "corrigir" },
      { texto: "Entrou dinheiro" },
    );
    await v.enviar(
      "Entrou: Confirmar grava e volta ao início",
      ENTROU,
      { ...noCredito, pedido, acao: "confirmar" },
      { texto: "a taxa da maquininha também" },
    );
    await v.enviar(
      "Entrou: toque duplo no Confirmar",
      ENTROU,
      { ...noCredito, pedido, acao: "confirmar" },
      { texto: "foi guardado uma vez só" },
    );
    await v.enviar(
      "Saiu: grava e volta ao início",
      SAIU,
      { valor: "35,50", forma: "pix", categoria: "p:aluguel", pedido: pedidoNovo() },
      { texto: "Pronto" },
    );
    exigirTelasLimpas(vistas);
  });

  it("Recebido: formulário, erros, conferência da taxa, gravação, já recebido e não achado", async () => {
    const d = await semear();
    const vistas: PaginaVista[] = [];
    const v = visitante(await f.entrarComoDono(), vistas);
    const RECEBER = (id: string) => `${INICIO}/receber/${id}`;
    await v.ver("Recebido de hoje", `${RECEBER(d.atendimentoDeHoje)}?dia=${diaDeHoje()}`, {
      texto: "Maria da Silva",
    });
    await v.ver(
      "Recebido de ontem (outro dia)",
      `${RECEBER(d.atendimentoDeOntem)}?dia=${diaDeHoje(-1)}`,
      {
        texto: "Ana Lima",
      },
    );
    await v.ver("Recebido já recebido (volta ao início)", RECEBER(d.atendimentoDeHojeJaRecebido), {
      texto: SUCESSOS.ja_recebido,
    });
    await v.ver("Recebido: atendimento que não existe", RECEBER(UUID_QUALQUER), {
      status: 404,
      texto: "Atendimento não encontrado",
    });
    await v.ver("Recebido: endereço sem sentido", RECEBER("abc"), {
      status: 404,
      texto: "Atendimento não encontrado",
    });
    const dia = diaDeHoje();
    await v.enviar(
      "Recebido: valor e forma errados",
      RECEBER(d.atendimentoDeHoje),
      { dia, valor: "", forma: "", data: "" },
      { status: 400, texto: "Digite o valor" },
    );
    const noCartao = { dia, valor: "80,00", forma: "cartao_debito", data: "" };
    await v.enviar("Recebido: conferência da taxa", RECEBER(d.atendimentoDeHoje), noCartao, {
      texto: "A maquininha fica com R$ 1,59.",
    });
    await v.enviar(
      "Recebido: Corrigir volta ao formulário",
      RECEBER(d.atendimentoDeHoje),
      { ...noCartao, acao: "corrigir" },
      { texto: "Maria da Silva" },
    );
    await v.enviar(
      "Recebido: Confirmar grava e volta ao início",
      RECEBER(d.atendimentoDeHoje),
      { ...noCartao, acao: "confirmar" },
      { texto: SUCESSOS.recebido_com_taxa },
    );
    await v.enviar(
      "Recebido: toque duplo",
      RECEBER(d.atendimentoDeHoje),
      { ...noCartao, acao: "confirmar" },
      { texto: SUCESSOS.ja_recebido },
    );
    await v.enviar(
      "Recebido de ontem pelo Pix, com a data do atendimento",
      RECEBER(d.atendimentoDeOntem),
      { dia: diaDeHoje(-1), valor: "60,00", forma: "pix", data: diaDeHoje(-1) },
      { texto: SUCESSOS.recebido },
    );
    exigirTelasLimpas(vistas);
  });

  it("Paguei: conta fixa e conta para pagar, com recusas, erros, gravação e toque duplo", async () => {
    const d = await semear();
    const vistas: PaginaVista[] = [];
    const v = visitante(await f.entrarComoDono(), vistas);
    const FIXA = (id: string) => `${INICIO}/pagar/fixa/${id}`;
    const CONTA = (id: string) => `${INICIO}/pagar/conta/${id}`;
    await v.ver("Paguei fixa com valor aproximado", FIXA(d.fixaLuz), {
      texto: "Paguei: Conta de luz",
    });
    await v.ver("Paguei fixa sem valor aproximado", FIXA(d.fixaInternet), {
      texto: "Digite o valor da conta deste mês",
    });
    await v.ver("Paguei fixa do resultado", `${FIXA(d.fixaLuz)}?mes=${mesDe(-1)}&volta=resultado`, {
      texto: "Paguei: Conta de luz",
    });
    await v.ver("Paguei fixa já paga (volta com aviso)", FIXA(d.fixaPaga), {
      texto: SUCESSOS.ja_pago,
    });
    await v.ver("Paguei fixa parada", FIXA(d.fixaParada), {
      texto: "Você parou de cobrar esta conta.",
    });
    await v.ver("Paguei fixa que ainda não começou", FIXA(d.fixaFutura), {
      texto: "Esta conta só começa em",
    });
    await v.ver("Paguei fixa de mês adiantado", `${FIXA(d.fixaLuz)}?mes=${mesDe(3)}`, {
      texto: "Só dá para pagar esta conta até o mês que vem.",
    });
    await v.ver("Paguei fixa que não existe", FIXA(UUID_QUALQUER), {
      status: 404,
      texto: "Conta não encontrada",
    });
    await v.ver("Paguei fixa, endereço sem sentido", FIXA("abc"), {
      status: 404,
      texto: "Conta não encontrada",
    });
    await v.enviar(
      "Paguei fixa: erros de campo",
      FIXA(d.fixaLuz),
      { mes: mesDe(0), volta: "inicio", valor: "abc", forma: "", data: "" },
      { status: 400, texto: "Escreva o valor com vírgula" },
    );
    await v.enviar(
      "Paguei fixa: conta parada no POST",
      FIXA(d.fixaParada),
      { mes: mesDe(0), volta: "inicio", valor: "10,00", forma: "pix", data: "" },
      { status: 409, texto: "Você parou de cobrar esta conta." },
    );
    const paga = { mes: mesDe(0), volta: "resultado", valor: "180,00", forma: "pix", data: "" };
    await v.enviar("Paguei fixa: grava e volta ao resultado", FIXA(d.fixaLuz), paga, {
      texto: SUCESSOS.pago,
    });
    await v.enviar("Paguei fixa: toque duplo", FIXA(d.fixaLuz), paga, { texto: SUCESSOS.ja_pago });

    await v.ver("Paguei conta para pagar (vencida)", CONTA(d.contaVencida), {
      texto: "Paguei: Conserto do ar",
    });
    await v.ver("Paguei conta para pagar (a vencer)", CONTA(d.contaAVencer), {
      texto: "Paguei: Material de limpeza",
    });
    await v.ver("Paguei conta cancelada", CONTA(d.contaCancelada), {
      status: 409,
      texto: "Esta conta foi cancelada e não pode ser paga.",
    });
    await v.ver("Paguei conta já paga (volta com aviso)", CONTA(d.contaPaga), {
      texto: SUCESSOS.ja_pago,
    });
    await v.ver("Paguei conta que não existe", CONTA(UUID_QUALQUER), {
      status: 404,
      texto: "Conta não encontrada",
    });
    await v.enviar(
      "Paguei conta: erros de campo",
      CONTA(d.contaVencida),
      { valor: "-5", forma: "", data: "" },
      { status: 400, texto: "O valor não pode ser negativo." },
    );
    await v.enviar(
      "Paguei conta: grava e volta ao início",
      CONTA(d.contaVencida),
      { valor: "200,00", forma: "dinheiro", data: "" },
      { texto: SUCESSOS.pago },
    );
    await v.enviar(
      "Paguei conta: toque duplo",
      CONTA(d.contaVencida),
      { valor: "200,00", forma: "dinheiro", data: "" },
      { texto: SUCESSOS.ja_pago },
    );
    exigirTelasLimpas(vistas);
  });

  it("lista do mês, Desfazer e suas recusas", async () => {
    const d = await semear();
    const vistas: PaginaVista[] = [];
    const v = visitante(await f.entrarComoDono(), vistas);
    const DESFAZER = (id: string) => `${INICIO}/desfazer/${id}`;
    const lista = await v.ver("lista do mês atual", MES, { texto: "Tudo de " });
    // O que a tela promete: um desfeito riscado e a taxa sob a entrada.
    expect(lista.corpo).toContain("<s>");
    expect(textoVisivel(lista.corpo)).toContain("A maquininha ficou com");
    expect(textoVisivel(lista.corpo)).toContain("Shampoo <b>e</b> condicionador & cia");
    expect(lista.corpo).not.toContain("<b>e</b>");
    await v.ver("lista do mês anterior", `${MES}?mes=${mesDe(-1)}`, { texto: "Tudo de " });
    await v.ver("lista de um mês sem nada", `${MES}?mes=${mesDe(-6)}`, {
      texto: "Nada neste mês.",
    });
    await v.ver("lista com mês de mentira (volta à lista)", `${MES}?mes=lixo`, {
      texto: "Tudo de ",
    });
    await v.ver("lista com aviso de desfeito", `${MES}?ok=desfeito`, { texto: SUCESSOS.desfeito });

    await v.ver("Desfazer uma entrada", DESFAZER(d.entradaSimples), {
      texto: "Desfazer a entrada",
    });
    await v.ver("Desfazer uma saída", DESFAZER(d.saida), { texto: "Desfazer a saída" });
    await v.ver("Desfazer uma entrada com taxa", DESFAZER(d.entradaComTaxa), {
      texto: "também será desfeita",
    });
    await v.ver("Desfazer de outro mês", `${DESFAZER(d.entradaDoMesPassado)}?mes=${mesDe(-1)}`, {
      texto: "Isso muda o resultado de",
    });
    await v.ver("Desfazer o que já foi desfeito (volta com aviso)", DESFAZER(d.entradaDesfeita), {
      texto: SUCESSOS.ja_desfeito,
    });
    await v.ver("Desfazer a taxa sozinha", DESFAZER(d.idDaTaxa), {
      status: 404,
      texto: "Movimento não encontrado",
    });
    await v.ver("Desfazer o que não existe", DESFAZER(UUID_QUALQUER), {
      status: 404,
      texto: "Movimento não encontrado",
    });
    await v.ver("Desfazer, endereço sem sentido", DESFAZER("abc"), {
      status: 404,
      texto: "Movimento não encontrado",
    });
    await v.enviar(
      "Desfazer a taxa pelo POST: recusa",
      DESFAZER(d.idDaTaxa),
      { mes: mesDe(0), motivo: "lancei_errado" },
      { status: 409, texto: MENSAGEM_DO_DESFAZER.desfaca_a_entrada },
    );
    await v.enviar(
      "Desfazer o estorno pelo POST: recusa",
      DESFAZER(d.idDoEstorno),
      { mes: mesDe(0) },
      { status: 409, texto: "" },
    );
    await v.enviar(
      "Desfazer grava e volta à lista",
      DESFAZER(d.entradaComTaxa),
      { mes: mesDe(0), motivo: "cliente_nao_pagou" },
      { texto: SUCESSOS.desfeito },
    );
    await v.enviar(
      "Desfazer: toque duplo",
      DESFAZER(d.entradaComTaxa),
      { mes: mesDe(0), motivo: "cliente_nao_pagou" },
      { texto: SUCESSOS.ja_desfeito },
    );
    exigirTelasLimpas(vistas);
  });

  it("resultado do mês: cheio, do mês anterior, vazio e com aviso", async () => {
    await semear();
    const vistas: PaginaVista[] = [];
    const v = visitante(await f.entrarComoDono(), vistas);
    const cheio = await v.ver("resultado do mês", RESULTADO, { texto: "Como a conta é feita" });
    const texto = textoVisivel(cheio.corpo);
    expect(texto).toContain("Contas fixas");
    expect(texto).toContain("Comparando com");
    await v.ver("resultado do mês anterior", `${RESULTADO}?mes=${mesDe(-1)}`, {
      texto: "Como a conta é feita",
    });
    await v.ver("resultado de um mês sem nada", `${RESULTADO}?mes=${mesDe(-6)}`, {
      texto: "ainda não entrou nem saiu dinheiro",
    });
    await v.ver("resultado com aviso de pago", `${RESULTADO}?ok=pago`, { texto: SUCESSOS.pago });
    await v.ver("resultado com mês de mentira (volta ao atual)", `${RESULTADO}?mes=2999-01`, {
      texto: "Como a conta é feita",
    });
    exigirTelasLimpas(vistas);
  });

  it("as telas de uma empresa vazia (sem nada semeado) também são limpas", async () => {
    const vistas: PaginaVista[] = [];
    const v = visitante(await f.entrarComoDono(), vistas);
    await v.ver("início vazio", INICIO, { texto: "Nada para pagar este mês." });
    await v.ver("lista vazia", MES, { texto: "Nada neste mês." });
    await v.ver("resultado vazio", RESULTADO, { texto: "Como a conta é feita" });
    exigirTelasLimpas(vistas);
  });

  it("o administrador atuando vê as mesmas telas limpas; o funcionário só o 404 do sistema", async () => {
    await semear();
    const vistas: PaginaVista[] = [];
    const { s } = await f.entrarComoAdmin();
    const v = visitante(s, vistas);
    await v.ver("início (administrador atuando)", INICIO, { texto: "Em " });
    await v.ver("resultado (administrador atuando)", RESULTADO, { texto: "Como a conta é feita" });
    const func = await f.entrarComoFuncionario();
    const vf = visitante(func, vistas);
    for (const caminho of [INICIO, ENTROU, MES, RESULTADO]) {
      const p = await vf.ver(`funcionário em ${caminho}`, caminho, {
        status: 404,
        texto: "Página não encontrada",
      });
      expect(p.corpo).toBe(paginaNaoEncontrada());
    }
    exigirTelasLimpas(vistas);
  });

  it("a varredura de verdade pega o que deve: contabilês, código interno, script e estilo", () => {
    const comDefeito = (corpo: string): PaginaVista => ({ nome: "falsa", status: 200, corpo });
    expect(() => exigirTelasLimpas([comDefeito("<p>Seu lançamento foi guardado.</p>")])).toThrow();
    expect(() => exigirTelasLimpas([comDefeito("<p>erro_interno</p>")])).toThrow();
    expect(() => exigirTelasLimpas([comDefeito("<p>ok</p><script>1</script>")])).toThrow();
    expect(() => exigirTelasLimpas([comDefeito('<p style="color:red">ok</p>')])).toThrow();
    expect(() =>
      exigirTelasLimpas([comDefeito("<title>Plano de contas</title><p>ok</p>")]),
    ).toThrow();
    expect(() =>
      exigirTelasLimpas([comDefeito('<a href="/x" aria-label="Ver o crédito">ok</a>')]),
    ).toThrow();
    expect(() =>
      exigirTelasLimpas([comDefeito("<p>Cartão de crédito e cartão de débito, com taxa.</p>")]),
    ).not.toThrow();
  });
});

// ---------------------------------------------------------------------------------------------
// Fatia 2.5b-2: as telas de Ajustes entram na varredura (só acréscimo)
// ---------------------------------------------------------------------------------------------

describe("Ajustes: frases sem palavra proibida", () => {
  it("cada motivo de recusa tem frase, e nenhuma tem palavra proibida", () => {
    expect(Object.keys(MENSAGEM_DA_CONTA_FIXA).sort()).toEqual(
      ["categoria", "comeca", "dia", "nao_encontrado", "nome", "nome_repetido", "valor"].sort(),
    );
    expect(Object.keys(MENSAGEM_DA_CONTA).sort()).toEqual(
      [
        "categoria",
        "conta_cancelada",
        "conta_paga",
        "descricao",
        "nao_encontrado",
        "pedido",
        "valor",
        "vencimento",
      ].sort(),
    );
    expect(Object.keys(MENSAGEM_DO_TIPO).sort()).toEqual(
      ["nao_encontrado", "nome", "nome_repetido", "nome_reservado", "tipo"].sort(),
    );
    for (const mapa of [MENSAGEM_DA_CONTA_FIXA, MENSAGEM_DA_CONTA, MENSAGEM_DO_TIPO]) {
      for (const [motivo, texto] of Object.entries(mapa)) {
        expect(texto.length, motivo).toBeGreaterThan(10);
        expect(palavraProibidaEm(texto), `${motivo}: ${texto}`).toBeNull();
      }
    }
  });

  it("as chaves novas de SUCESSOS são conhecidas", () => {
    for (const chave of [
      "fixa_criada",
      "fixa_mudada",
      "fixa_parada",
      "fixa_ativa",
      "conta_criada",
      "conta_mudada",
      "conta_cancelada",
      "conta_reaberta",
      "tipo_criado",
      "tipo_mudado",
      "tipo_parado",
      "tipo_ativo",
      "taxa_salva",
      "taxa_igual",
    ]) {
      expect(ehChaveSucesso(chave), chave).toBe(true);
    }
  });
});

describe("Ajustes: palavras proibidas em todas as telas (com banco)", () => {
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

  it("todas as páginas de Ajustes, cheias, vazias e com erro, saem limpas", async () => {
    const A = "/painel/financeiro/ajustes";
    const db = f.w.db;
    const empresa = f.empresaA();
    await f.cad.salvarTaxas(f.quem(), { debitoBp: 199, creditoBp: null });
    const tipo = await semearCategoria(db, empresa, { tipo: "saiu", nome: "Café da equipe" });
    const parado = await semearCategoria(db, empresa, {
      tipo: "entrou",
      nome: "Aulas",
      ativa: false,
    });
    const fixa = await semearContaFixa(db, empresa, { nome: "Conta de luz" });
    const fixaParada = await semearContaFixa(db, empresa, { nome: "Revista", ativa: false });
    const aberta = await semearContaAvulsa(db, empresa, { descricao: "Conserto do ar" });
    const paga = await semearContaAvulsa(db, empresa, { descricao: "Vidraceiro" });
    const cancelada = await semearContaAvulsa(db, empresa, {
      descricao: "Reforma",
      cancelada: true,
    });
    await f.fin.pagarContaAvulsa(f.quem(), { contaId: paga, forma: "pix" });

    const s = await f.entrarComoDono();
    const vistas: PaginaVista[] = [];
    const ver = async (nome: string, r: Awaited<ReturnType<typeof obter>>) => {
      vistas.push({ nome, status: r.statusCode, corpo: r.body });
    };
    for (const [nome, url] of [
      ["ajustes", A],
      ["fixa nova", `${A}/fixas/nova`],
      ["fixa", `${A}/fixas/${fixa}`],
      ["fixa parada", `${A}/fixas/${fixaParada}`],
      ["conta nova", `${A}/contas/nova`],
      ["conta aberta", `${A}/contas/${aberta}`],
      ["conta paga", `${A}/contas/${paga}`],
      ["conta cancelada", `${A}/contas/${cancelada}`],
      ["tipos", `${A}/tipos`],
      ["tipo", `${A}/tipos/${tipo}`],
      ["taxa", `${A}/taxa`],
      ["não achei fixa", `${A}/fixas/0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d99`],
      ["não achei tipo", `${A}/tipos/lixo`],
    ] as const) {
      await ver(nome, await obter(s, url));
    }
    for (const chave of Object.keys(SUCESSOS)) {
      await ver(
        `ajustes com aviso ${chave}`,
        await obter(s, `${A}?ok=${chave}&conta=${fixaParada}`),
      );
      await ver(
        `tipos com aviso ${chave}`,
        await obter(s, `${A}/tipos?ok=${chave}&tipo=${parado}`),
      );
    }
    const pedido = valorDoCampo((await obter(s, `${A}/contas/nova`)).body, "pedido") ?? "";
    for (const [nome, url, corpo] of [
      [
        "fixa: tudo errado",
        `${A}/fixas/nova`,
        { nome: "", categoria: "", dia: "40", valor: "x", comeca: "z" },
      ],
      [
        "fixa: nome repetido",
        `${A}/fixas/nova`,
        { nome: "Conta de luz", categoria: "p:aluguel", dia: "5", valor: "", comeca: "este_mes" },
      ],
      [
        "conta: tudo errado",
        `${A}/contas/nova`,
        { descricao: "", categoria: "", valor: "0", vencimento: "", pedido },
      ],
      [
        "conta: sem pedido",
        `${A}/contas/nova`,
        {
          descricao: "x",
          categoria: "p:aluguel",
          valor: "1",
          vencimento: "2026-12-31",
          pedido: "",
        },
      ],
      [
        "conta paga: editar",
        `${A}/contas/${paga}`,
        { descricao: "x", categoria: "p:aluguel", valor: "1", vencimento: "2026-12-31" },
      ],
      ["tipo: nome pronto", `${A}/tipos/novo`, { nome: "Aluguel", tipo: "saiu" }],
      ["tipo: nome repetido", `${A}/tipos/novo`, { nome: "café da equipe", tipo: "saiu" }],
      ["tipo: sem escolha", `${A}/tipos/novo`, { nome: "Algo", tipo: "" }],
      ["tipo: renomear vazio", `${A}/tipos/${tipo}`, { nome: "" }],
      ["taxa: erradas", `${A}/taxa`, { debito: "21", credito: "-1" }],
      ["taxa: texto", `${A}/taxa`, { debito: "abc", credito: "" }],
    ] as const) {
      await ver(nome, await postarLogado(s, url, corpo));
    }
    exigirTelasLimpas(vistas);
    expect(vistas.some((p) => p.status === 400)).toBe(true);
  });
});
