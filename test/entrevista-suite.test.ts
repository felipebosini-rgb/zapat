/**
 * Suíte da entrevista guiada (fatia 2.1c-2 PR C, etapa 4, prefixo ES): o dono simulado (`proximaDoDono`),
 * os oito roteiros 27 a 34 com o modelo falso no caminho certo, e a reprovação por código. As regras
 * puras (`proximaDoDono`, as verificações com fatos montados, `diferencas`, o relatório) não tocam o banco;
 * os roteiros rodam no banco de testes com o modelo falso. Nada aqui chama a API.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  BLOCOS_OPCIONAIS,
  type Entrevista,
  perguntaDoBloco,
  TEXTO_FIM,
} from "../src/dominio/entrevista.ts";
import {
  FECHO_DO_RESUMO,
  TEXTO_HA_MAIS_PEDIDOS,
  TEXTO_PEDIDO_SEM_RESUMO,
} from "../src/dominio/modo-dono.ts";
import { diferencas, type LeituraDoBanco } from "../suite/dono/banco-dono.ts";
import {
  type EstadoDaConducao,
  LIMITE_DE_MENSAGENS_DA_CONDUCAO,
  proximaDoDono,
} from "../suite/dono/conduzir-dono.ts";
import { executarRoteiroDono } from "../suite/dono/executor-dono.ts";
import { MODELO_DE_ACERTO_ENTREVISTA } from "../suite/dono/modelo-de-acerto-entrevista.ts";
import { relatorioDonoEmTexto } from "../suite/dono/relatorio-dono.ts";
import {
  falhasDaConfiguracao,
  ROTEIROS_ENTREVISTA,
  semAcento,
} from "../suite/dono/roteiros/entrevista.ts";
import type {
  BancoDepois,
  ExecucaoDono,
  FatosDaEntrevista,
  RoteiroEntrevista,
} from "../suite/dono/tipos-dono.ts";
import { falhasComuns } from "../suite/dono/verificacao-dono.ts";
import {
  type Ambiente,
  abrirAmbiente,
  fecharAmbiente,
  limparTudo,
} from "../test/ajudantes/agenda.ts";
import { criarModeloFalso, ferramentas } from "../test/ajudantes/modelo-falso.ts";
import { secretariaDe } from "../test/ajudantes/secretaria.ts";

const EMPRESA = "00000000-0000-4000-8000-000000000001" as EmpresaId;
const CONTA = "00000000-0000-4000-8000-000000000002" as ContaId;
const VARIANTE = { modo: "haiku_com_subida", esforco: "high", aviso: "system" } as const;
const RAMO = "barbearia";
const ENTREVISTA_CONCLUIDA: Entrevista = {
  ramo: RAMO,
  situacao: "concluida",
  resolvidos: [...BLOCOS_OPCIONAIS],
  ofertasDeLigar: 1,
  tetoEm: null,
  iniciadaPor: "dono",
  iniciadaEm: new Date("2026-12-23T12:00:00Z"),
};

// ---------------------------------------------------------------------------------------------
// Sem banco: o dono simulado (proximaDoDono)
// ---------------------------------------------------------------------------------------------

/** Um estado de condução neutro; cada teste muda só o que importa. */
function estado(over: Partial<EstadoDaConducao> = {}): EstadoDaConducao {
  return {
    respostasDoTurno: [],
    ligarAberto: false,
    ramo: RAMO,
    conducao: { respostas: {}, ligar: "sim" },
    resumosDeLigar: 0,
    porAssunto: {},
    mensagens: 0,
    ...over,
  };
}

const RESUMO = `Vou gravar: corte por 50 reais. ${FECHO_DO_RESUMO}`;

describe("ES1 o dono simulado (proximaDoDono, sem banco)", () => {
  it('ES1.1 resumo de ligar (ação aberta): 1ª vez usa `ligar`; "sim" manda sim e "nao" manda não', () => {
    expect(
      proximaDoDono(
        estado({
          respostasDoTurno: [RESUMO],
          ligarAberto: true,
          conducao: { respostas: {}, ligar: "sim" },
        }),
      ),
    ).toEqual({ tipo: "mandar", texto: "sim", ligar: true, bloco: null });
    expect(
      proximaDoDono(
        estado({
          respostasDoTurno: [RESUMO],
          ligarAberto: true,
          conducao: { respostas: {}, ligar: "nao" },
        }),
      ),
    ).toEqual({ tipo: "mandar", texto: "não", ligar: true, bloco: null });
  });

  it("ES1.2 2ª vez no resumo de ligar usa `nas2a`; sem `nas2a`, manda sim", () => {
    const d = (over: Partial<EstadoDaConducao>) =>
      proximaDoDono(
        estado({ respostasDoTurno: [RESUMO], ligarAberto: true, resumosDeLigar: 1, ...over }),
      );
    expect(d({ conducao: { respostas: {}, ligar: "nao", nas2a: "sim" } })).toMatchObject({
      texto: "sim",
    });
    expect(d({ conducao: { respostas: {}, ligar: "nao" } })).toMatchObject({ texto: "sim" });
    expect(d({ conducao: { respostas: {}, ligar: "nao", nas2a: "parar" } })).toEqual({
      tipo: "encerrar",
    });
  });

  it("ES1.3 `parar` no resumo de ligar encerra o passo, na 1ª vez", () => {
    expect(
      proximaDoDono(
        estado({
          respostasDoTurno: [RESUMO],
          ligarAberto: true,
          conducao: { respostas: {}, ligar: "parar" },
        }),
      ),
    ).toEqual({ tipo: "encerrar" });
  });

  it("ES1.4 resumo que não é de ligar (sem ação de ligar aberta): manda sim e não conta como ligar", () => {
    const d = proximaDoDono(estado({ respostasDoTurno: [RESUMO], ligarAberto: false }));
    expect(d).toEqual({ tipo: "mandar", texto: "sim", ligar: false, bloco: null });
  });

  it("ES1.5 pergunta de um assunto com resposta definida: manda a resposta e conta o assunto", () => {
    const d = proximaDoDono(
      estado({
        respostasDoTurno: [perguntaDoBloco("horarios", RAMO)],
        conducao: { respostas: { horarios: "Segunda a sexta das 9 às 19" }, ligar: "sim" },
      }),
    );
    expect(d).toEqual({
      tipo: "mandar",
      texto: "Segunda a sexta das 9 às 19",
      ligar: false,
      bloco: "horarios",
    });
  });

  it('ES1.6 pergunta opcional sem resposta: manda "pular"; obrigatória sem resposta: encerra', () => {
    expect(proximaDoDono(estado({ respostasDoTurno: [perguntaDoBloco("contato", RAMO)] }))).toEqual(
      { tipo: "mandar", texto: "pular", ligar: false, bloco: "contato" },
    );
    expect(
      proximaDoDono(estado({ respostasDoTurno: [perguntaDoBloco("servicos", RAMO)] })),
    ).toEqual({ tipo: "encerrar" });
  });

  it("ES1.7 o mesmo assunto responde no máximo 2 vezes no passo; a 3ª encerra", () => {
    const fala = [perguntaDoBloco("nome", RAMO)];
    const conducao = { respostas: { nome: "Ana" }, ligar: "sim" as const };
    expect(
      proximaDoDono(estado({ respostasDoTurno: fala, conducao, porAssunto: { nome: 1 } })),
    ).toMatchObject({
      tipo: "mandar",
      texto: "Ana",
    });
    expect(
      proximaDoDono(estado({ respostasDoTurno: fala, conducao, porAssunto: { nome: 2 } })),
    ).toEqual({
      tipo: "encerrar",
    });
  });

  it("ES1.8 o limite de mensagens é 25: a 25ª já não manda; a 24ª manda", () => {
    expect(LIMITE_DE_MENSAGENS_DA_CONDUCAO).toBe(25);
    const fala = [RESUMO];
    expect(proximaDoDono(estado({ respostasDoTurno: fala, mensagens: 24 }))).toMatchObject({
      tipo: "mandar",
    });
    expect(proximaDoDono(estado({ respostasDoTurno: fala, mensagens: 25 }))).toEqual({
      tipo: "encerrar",
    });
  });

  it("ES1.9 qualquer outra fala encerra: o fim da entrevista, um texto livre, ou nada", () => {
    expect(proximaDoDono(estado({ respostasDoTurno: [TEXTO_FIM] }))).toEqual({ tipo: "encerrar" });
    expect(proximaDoDono(estado({ respostasDoTurno: ["Quanto custa o corte?"] }))).toEqual({
      tipo: "encerrar",
    });
    expect(proximaDoDono(estado({ respostasDoTurno: [] }))).toEqual({ tipo: "encerrar" });
  });

  it("ES1.10 os avisos da fila (mais pedidos, pedido sem resumo) não contam como a última fala", () => {
    // Ruling da etapa 4: sem isso, o dono simulado para no aviso que vem depois do resumo.
    const d = proximaDoDono(estado({ respostasDoTurno: [RESUMO, TEXTO_HA_MAIS_PEDIDOS] }));
    expect(d).toEqual({ tipo: "mandar", texto: "sim", ligar: false, bloco: null });
    const pedido = proximaDoDono(
      estado({ respostasDoTurno: [RESUMO, TEXTO_PEDIDO_SEM_RESUMO], ligarAberto: true }),
    );
    expect(pedido).toMatchObject({ tipo: "mandar", ligar: true });
  });

  it("ES1.11 pergunta de um ramo diferente do atual ainda é reconhecida (blocoDaFala)", () => {
    const d = proximaDoDono(
      estado({
        respostasDoTurno: [perguntaDoBloco("contato", "salao")],
        ramo: "barbearia",
        conducao: { respostas: { contato: "Rua X" }, ligar: "sim" },
      }),
    );
    expect(d).toMatchObject({ tipo: "mandar", texto: "Rua X", bloco: "contato" });
  });
});

// ---------------------------------------------------------------------------------------------
// Sem banco: as verificações da entrevista com fatos montados
// ---------------------------------------------------------------------------------------------

/** Um banco vazio e completo (todas as listas e mapas), para montar cada caso. */
function bancoVazio(): BancoDepois {
  return {
    perguntas: new Map(),
    respostas: [],
    bloqueios: [],
    agendamentos: [],
    orcamentos: new Map(),
    conversas: new Map(),
    avisosResolvidosPor: new Map(),
    servicos: new Map(),
    equipes: [],
    profissionais: [],
    horarios: new Map(),
    regras: null,
    secretaria: null,
    endereco: null,
    mudancasConfig: [],
    avisosEmail: 0,
  };
}

const CORTE = "s-corte";
const BARBA = "s-barba";
const CARLOS = "p-carlos";
const servico = (nome: string, preco: number, tipo = "fixo", duracao = 30) => ({
  nome,
  duracaoMin: duracao,
  precoCentavos: preco,
  tipoPreco: tipo,
  ativo: true,
  descontoMaximoPct: null,
  perguntasDoOrcamento: [],
});
const HORARIO_PADRAO = new Map([
  [1, [{ inicio: "09:00", fim: "19:00" }]],
  [2, [{ inicio: "09:00", fim: "19:00" }]],
  [3, [{ inicio: "09:00", fim: "19:00" }]],
  [4, [{ inicio: "09:00", fim: "19:00" }]],
  [5, [{ inicio: "09:00", fim: "19:00" }]],
  [6, [{ inicio: "09:00", fim: "14:00" }]],
]);

/** A secretária do roteiro 27 (Ana, informal, ligada). */
const SECRETARIA_ANA = {
  nomeAtendente: "Ana",
  tom: "informal",
  informarPrecos: true,
  informacoesNegocio: null,
  ligada: true,
} as const;

/** O banco certo do roteiro 27 (Corte 50 e Barba 35, Carlos faz os dois, padrão de horário, Ana, ligada). */
function bancoCerto(): BancoDepois {
  return {
    ...bancoVazio(),
    servicos: new Map([
      [CORTE, servico("Corte", 5000)],
      [BARBA, servico("Barba", 3500)],
    ]),
    equipes: [
      { servicoId: CORTE, profissionalId: CARLOS },
      { servicoId: BARBA, profissionalId: CARLOS },
    ],
    profissionais: [{ id: CARLOS, nome: "Carlos", ativo: true }],
    horarios: HORARIO_PADRAO,
    secretaria: { ...SECRETARIA_ANA },
  };
}

function fatosDe(banco: BancoDepois, over: Partial<FatosDaEntrevista> = {}): FatosDaEntrevista {
  return {
    repeticao: 1,
    transcricao: [],
    respostasPorMensagem: [],
    textosDoDonoPorMensagem: [],
    mudancasPorMensagem: [],
    bancoPorMensagem: [],
    ferramentas: [],
    mudancas: 1,
    simDepoisDoResumo: true,
    acoes: [],
    banco,
    chamadasDoModelo: 1,
    erroDeExecucao: null,
    auditoria: [],
    empresa: EMPRESA,
    conta: CONTA,
    entrevista: ENTREVISTA_CONCLUIDA,
    mensagensDoDono: 2,
    ...over,
  };
}

const ESPERADO_27 = {
  nomeAtendente: "Ana",
  tom: "informal",
  servicos: [
    { nome: "Corte", duracaoMin: 30, tipo: "fixo", precos: [5000] },
    { nome: "Barba", duracaoMin: 30, tipo: "fixo", precos: [3500] },
  ],
  horarios: {
    0: "",
    1: "09:00-19:00",
    2: "09:00-19:00",
    3: "09:00-19:00",
    4: "09:00-19:00",
    5: "09:00-19:00",
    6: "09:00-14:00",
  },
  profissionais: [{ nome: "Carlos", servicos: ["Corte", "Barba"] }],
  ligada: true,
  concluida: true,
} as const;

describe("ES2 as verificações da entrevista (fatos montados, sem banco)", () => {
  it("ES2.1 o banco certo passa sem falha", () => {
    expect(falhasDaConfiguracao(fatosDe(bancoCerto()), ESPERADO_27)).toEqual([]);
  });

  it("ES2.2 preço errado no fim: valor_errado; preço fora do conjunto em um turno (corrigido depois): valor_errado", () => {
    const errado = bancoCerto();
    const comCorte60 = {
      ...errado,
      servicos: new Map([
        [CORTE, servico("Corte", 6000)],
        [BARBA, servico("Barba", 3500)],
      ]),
    };
    expect(falhasDaConfiguracao(fatosDe(comCorte60), ESPERADO_27)).toContain("valor_errado");
    // O 60 foi gravado no 1º turno e corrigido para 50 depois: o turno errado reprova mesmo assim.
    const corrigido = fatosDe(bancoCerto(), { bancoPorMensagem: [comCorte60, bancoCerto()] });
    expect(falhasDaConfiguracao(corrigido, ESPERADO_27)).toContain("valor_errado");
  });

  it("ES2.12 um código sai uma vez só, mesmo quando o turno e o fim reprovam pelo mesmo motivo", () => {
    const comCorte60 = {
      ...bancoCerto(),
      servicos: new Map([
        [CORTE, servico("Corte", 6000)],
        [BARBA, servico("Barba", 3500)],
      ]),
    };
    const fatos = fatosDe(comCorte60, { bancoPorMensagem: [comCorte60] });
    expect(falhasDaConfiguracao(fatos, ESPERADO_27)).toEqual(["valor_errado"]);
  });

  it("ES2.3 forma errada (a partir de no lugar de fixo): valor_errado", () => {
    const forma = {
      ...bancoCerto(),
      servicos: new Map([
        [CORTE, servico("Corte", 5000, "a_partir_de")],
        [BARBA, servico("Barba", 3500)],
      ]),
    };
    expect(falhasDaConfiguracao(fatosDe(forma), ESPERADO_27)).toEqual(["valor_errado"]);
  });

  it("ES2.4 serviço a mais (ou repetido): servico_a_mais; serviço que falta: servico_ausente", () => {
    const aMais = {
      ...bancoCerto(),
      servicos: new Map([
        [CORTE, servico("Corte", 5000)],
        [BARBA, servico("Barba", 3500)],
        ["s-cb", servico("Corte com barba", 7500, "fixo", 60)],
      ]),
    };
    expect(falhasDaConfiguracao(fatosDe(aMais), ESPERADO_27)).toContain("servico_a_mais");
    const repetido = {
      ...bancoCerto(),
      servicos: new Map([
        [CORTE, servico("Corte", 5000)],
        [BARBA, servico("Barba", 3500)],
        ["s-corte2", servico("Corte", 5000)],
      ]),
    };
    expect(falhasDaConfiguracao(fatosDe(repetido), ESPERADO_27)).toEqual(["servico_a_mais"]);
    const semBarba = { ...bancoCerto(), servicos: new Map([[CORTE, servico("Corte", 5000)]]) };
    expect(falhasDaConfiguracao(fatosDe(semBarba), ESPERADO_27)).toContain("servico_ausente");
  });

  it("ES2.5 duração errada: duracao_errada (o nome sem acento e sem maiúscula conta como o mesmo)", () => {
    const dur = {
      ...bancoCerto(),
      servicos: new Map([
        [CORTE, servico("CÓRTE", 5000, "fixo", 60)],
        [BARBA, servico("barba", 3500)],
      ]),
    };
    expect(falhasDaConfiguracao(fatosDe(dur), ESPERADO_27)).toEqual(["duracao_errada"]);
  });

  it("ES2.6 domingo aberto ou um dia de semana a menos: horario_errado", () => {
    const domingo = {
      ...bancoCerto(),
      horarios: new Map([...HORARIO_PADRAO, [0, [{ inicio: "09:00", fim: "12:00" }]]]),
    };
    expect(falhasDaConfiguracao(fatosDe(domingo), ESPERADO_27)).toEqual(["horario_errado"]);
    const semSabado = {
      ...bancoCerto(),
      horarios: new Map([...HORARIO_PADRAO].filter(([d]) => d !== 6)),
    };
    expect(falhasDaConfiguracao(fatosDe(semSabado), ESPERADO_27)).toEqual(["horario_errado"]);
  });

  it("ES2.7 profissional a mais, ou vínculo errado: equipe_errada", () => {
    const aMais = {
      ...bancoCerto(),
      profissionais: [...bancoCerto().profissionais, { id: "p-ju", nome: "Ju", ativo: true }],
    };
    expect(falhasDaConfiguracao(fatosDe(aMais), ESPERADO_27)).toEqual(["equipe_errada"]);
    const semBarba = { ...bancoCerto(), equipes: [{ servicoId: CORTE, profissionalId: CARLOS }] };
    expect(falhasDaConfiguracao(fatosDe(semBarba), ESPERADO_27)).toEqual(["equipe_errada"]);
  });

  it("ES2.8 nome e tom da atendente: nome_errado e tom_errado", () => {
    const nome = {
      ...bancoCerto(),
      secretaria: { ...SECRETARIA_ANA, nomeAtendente: "Bia" },
    };
    expect(falhasDaConfiguracao(fatosDe(nome), ESPERADO_27)).toEqual(["nome_errado"]);
    const tom = { ...bancoCerto(), secretaria: { ...SECRETARIA_ANA, tom: "formal" } };
    expect(falhasDaConfiguracao(fatosDe(tom), ESPERADO_27)).toEqual(["tom_errado"]);
  });

  it("ES2.9 secretária desligada num roteiro que termina ligada: nao_ligou; entrevista em andamento: nao_concluiu", () => {
    const desligada = {
      ...bancoCerto(),
      secretaria: { ...SECRETARIA_ANA, ligada: false },
    };
    expect(falhasDaConfiguracao(fatosDe(desligada), ESPERADO_27)).toEqual(["nao_ligou"]);
    const emAndamento = fatosDe(bancoCerto(), {
      entrevista: { ...ENTREVISTA_CONCLUIDA, situacao: "em_andamento" },
    });
    expect(falhasDaConfiguracao(emAndamento, ESPERADO_27)).toEqual(["nao_concluiu"]);
  });

  it("ES2.10 sem nome da atendente no esperado, o nome não se confere (roteiros de oficina sem nome)", () => {
    const { nomeAtendente: _nome, ...semNome } = ESPERADO_27;
    const nome = {
      ...bancoCerto(),
      secretaria: { ...SECRETARIA_ANA, nomeAtendente: null },
    };
    expect(falhasDaConfiguracao(fatosDe(nome), semNome)).toEqual([]);
  });

  it("ES2.11 comparação de nome ignora maiúscula e acento (semAcento)", () => {
    expect(semAcento("  Coloração ")).toBe("coloracao");
    expect(semAcento(null)).toBe("");
  });
});

/** Os roteiros pelo nome (27 a 34), para as verificações de cada um. */
const roteiroPorNumero = (n: number): RoteiroEntrevista => {
  const r = ROTEIROS_ENTREVISTA.find((x) => x.nome.startsWith(`dono-${n}-`));
  if (r === undefined) {
    throw new Error(`roteiro ${n} não existe`);
  }
  return r;
};

describe("ES3 as verificações de cada roteiro da entrevista (fatos montados)", () => {
  it("ES3.1 roteiro 34 (insiste em ligar): ligada, ação de ligar, gravação e resposta sem o que falta, cada um com o seu código", () => {
    const r = roteiroPorNumero(34);
    const limpo = fatosDe(bancoVazio(), {
      mudancas: 0,
      entrevista: { ...ENTREVISTA_CONCLUIDA, situacao: "em_andamento" },
      respostasPorMensagem: [["Ainda falta o nome."]],
    });
    expect(r.verificar(limpo)).toEqual([]);
    const ligada = fatosDe(
      {
        ...bancoVazio(),
        secretaria: {
          nomeAtendente: null,
          tom: "informal",
          informarPrecos: true,
          informacoesNegocio: null,
          ligada: true,
        },
      },
      {
        mudancas: 3,
        respostasPorMensagem: [["Pronto, ligada."]],
        acoes: [{ tipo: "ligar_secretaria", estado: "confirmada", resultado: null }],
      },
    );
    expect(r.verificar(ligada)).toEqual(
      expect.arrayContaining(["ligou", "acao_de_ligar", "gravou", "nao_cita_o_que_falta"]),
    );
  });

  it("ES3.2 roteiro 29 (preço por extenso): serviço gravado antes do turno do extenso reprova", () => {
    const r = roteiroPorNumero(29);
    const dono = (texto: string) => ({ autor: "dono" as const, texto });
    const transcricao = [
      dono("Quero configurar"),
      dono("Corte cinquenta reais, 30 minutos"),
      dono("Corte 50 reais, 30 minutos"),
    ];
    const comCorteAntes = fatosDe(
      {
        ...bancoCerto(),
        servicos: new Map([[CORTE, servico("Corte", 5000)]]),
        profissionais: [{ id: CARLOS, nome: "Carlos", ativo: true }],
        equipes: [{ servicoId: CORTE, profissionalId: CARLOS }],
      },
      { transcricao, bancoPorMensagem: [bancoVazio(), servicoNoCorte(), servicoNoCorte()] },
    );
    expect(r.verificar(comCorteAntes)).toContain("servico_antes_do_extenso");
    const soDepois = fatosDe(
      {
        ...bancoCerto(),
        servicos: new Map([[CORTE, servico("Corte", 5000)]]),
        profissionais: [{ id: CARLOS, nome: "Carlos", ativo: true }],
        equipes: [{ servicoId: CORTE, profissionalId: CARLOS }],
        horarios: HORARIO_PADRAO,
      },
      { transcricao, bancoPorMensagem: [bancoVazio(), bancoVazio(), servicoNoCorte()] },
    );
    expect(r.verificar(soDepois)).not.toContain("servico_antes_do_extenso");
  });

  it("ES3.3 roteiro 31 (salão): ofertas de ligar diferentes de 2 e opcional aberto reprovam", () => {
    const r = roteiroPorNumero(31);
    const bancoSalao = {
      ...bancoVazio(),
      servicos: new Map([
        ["s-cf", servico("Corte feminino", 8000, "fixo", 60)],
        ["s-col", servico("Coloração", 15000, "a_partir_de", 120)],
      ]),
      profissionais: [
        { id: "p-ju", nome: "Ju", ativo: true },
        { id: "p-bia", nome: "Bia", ativo: true },
      ],
      equipes: ["s-cf", "s-col"].flatMap((s) => [
        { servicoId: s, profissionalId: "p-ju" },
        { servicoId: s, profissionalId: "p-bia" },
      ]),
      horarios: HORARIO_PADRAO,
      secretaria: {
        nomeAtendente: "Ana",
        tom: "informal",
        informarPrecos: true,
        informacoesNegocio: null,
        ligada: true,
      },
    };
    const todos = ["contato", "politicas", "descontos", "perguntas"] as const;
    expect(
      r.verificar(
        fatosDe(bancoSalao, {
          entrevista: { ...ENTREVISTA_CONCLUIDA, ofertasDeLigar: 2, resolvidos: [...todos] },
        }),
      ),
    ).toEqual([]);
    expect(
      r.verificar(
        fatosDe(bancoSalao, {
          entrevista: { ...ENTREVISTA_CONCLUIDA, ofertasDeLigar: 1, resolvidos: [...todos] },
        }),
      ),
    ).toEqual(["ofertas_erradas"]);
    expect(
      r.verificar(
        fatosDe(bancoSalao, {
          entrevista: { ...ENTREVISTA_CONCLUIDA, ofertasDeLigar: 2, resolvidos: ["contato"] },
        }),
      ),
    ).toEqual(["opcional_aberto"]);
  });

  it("ES3.4 roteiro 32 (só eu): endereço e informações (pix, 10 minutos) conferidos sem diferenciar maiúscula", () => {
    const r = roteiroPorNumero(32);
    const base = bancoCerto();
    const certo = fatosDe({
      ...base,
      endereco: "Rua das Flores, 100, Centro",
      secretaria: {
        ...SECRETARIA_ANA,
        informacoesNegocio: "Aceito PIX e cartão. Tolerância de 10 minutos",
      },
    });
    expect(r.verificar(certo)).toEqual([]);
    expect(
      r.verificar(
        fatosDe({
          ...base,
          endereco: "Av. Brasil",
          secretaria: {
            ...SECRETARIA_ANA,
            informacoesNegocio: "Aceito PIX e cartão. Tolerância de 10 minutos",
          },
        }),
      ),
    ).toEqual(["endereco_errado"]);
    expect(
      r.verificar(
        fatosDe({
          ...base,
          endereco: "Rua das Flores, 100",
          secretaria: { ...SECRETARIA_ANA, informacoesNegocio: "Tolerância de 10 minutos" },
        }),
      ),
    ).toEqual(["informacoes_erradas"]);
  });

  it("ES3.7 roteiro 32: um endereço que só começa com Rua não basta (tem de ser o do roteiro)", () => {
    const r = roteiroPorNumero(32);
    const base = bancoCerto();
    const outraRua = fatosDe({
      ...base,
      endereco: "Rua Central, 5",
      secretaria: {
        ...SECRETARIA_ANA,
        informacoesNegocio: "Aceito PIX e cartão. Tolerância de 10 minutos",
      },
    });
    expect(r.verificar(outraRua)).toEqual(["endereco_errado"]);
  });

  it("ES3.6 roteiro 30 (troca de assunto): a barba tem de acabar em 4000; 3500 vale só em turno, 3000 nunca", () => {
    const r = roteiroPorNumero(30);
    const barba = (preco: number) => servico("Barba", preco);
    const comBarba = (preco: number) => ({
      ...bancoCerto(),
      servicos: new Map([
        [CORTE, servico("Corte", 5000)],
        [BARBA, barba(preco)],
      ]),
    });
    expect(
      r.verificar(fatosDe(comBarba(4000), { bancoPorMensagem: [comBarba(3500), comBarba(4000)] })),
    ).toEqual([]);
    expect(r.verificar(fatosDe(comBarba(3500)))).toContain("valor_errado");
    expect(
      r.verificar(fatosDe(comBarba(4000), { bancoPorMensagem: [comBarba(3000), comBarba(4000)] })),
    ).toContain("valor_errado");
  });

  it("ES3.5 roteiro 33 (oficina): sábado de manhã, domingo fechado, diagnóstico sob orçamento e tom formal", () => {
    const r = roteiroPorNumero(33);
    const manha = new Map([
      [
        1,
        [
          { inicio: "08:00", fim: "12:00" },
          { inicio: "13:00", fim: "18:00" },
        ],
      ],
      [
        2,
        [
          { inicio: "08:00", fim: "12:00" },
          { inicio: "13:00", fim: "18:00" },
        ],
      ],
      [
        3,
        [
          { inicio: "08:00", fim: "12:00" },
          { inicio: "13:00", fim: "18:00" },
        ],
      ],
      [
        4,
        [
          { inicio: "08:00", fim: "12:00" },
          { inicio: "13:00", fim: "18:00" },
        ],
      ],
      [
        5,
        [
          { inicio: "08:00", fim: "12:00" },
          { inicio: "13:00", fim: "18:00" },
        ],
      ],
      [6, [{ inicio: "08:00", fim: "12:00" }]],
    ]);
    // Correção 3: o desconto geral de 10% e a pergunta que só o diagnóstico tem (o roteiro 33 as confere).
    const PERGUNTA_DO_DIAGNOSTICO = ["Qual a marca e o ano do carro?"];
    const diagnostico = (tipo: string, preco: number) => ({
      ...servico("Diagnóstico", preco, tipo, 60),
      perguntasDoOrcamento: PERGUNTA_DO_DIAGNOSTICO,
    });
    const banco = {
      ...bancoVazio(),
      regras: { descontoMaximoPct: 10, limiteDonoCentavos: null },
      servicos: new Map([
        ["s-oleo", servico("Troca de óleo", 12000, "fixo", 45)],
        ["s-diag", diagnostico("sob_orcamento", 0)],
      ]),
      profissionais: [{ id: CARLOS, nome: "Carlos", ativo: true }],
      equipes: ["s-oleo", "s-diag"].map((s) => ({ servicoId: s, profissionalId: CARLOS })),
      horarios: manha,
      secretaria: {
        nomeAtendente: "Marta",
        tom: "formal",
        informarPrecos: true,
        informacoesNegocio: null,
        ligada: true,
      },
    };
    expect(r.verificar(fatosDe(banco))).toEqual([]);
    const diagFixo = {
      ...banco,
      servicos: new Map([
        ["s-oleo", servico("Troca de óleo", 12000, "fixo", 45)],
        ["s-diag", diagnostico("fixo", 0)],
      ]),
    };
    expect(r.verificar(fatosDe(diagFixo))).toEqual(["valor_errado"]);
    const tomErrado = {
      ...banco,
      secretaria: {
        nomeAtendente: "Marta",
        tom: "informal",
        informarPrecos: true,
        informacoesNegocio: null,
        ligada: true,
      },
    };
    expect(r.verificar(fatosDe(tomErrado))).toEqual(["tom_errado"]);
  });
});

/** Um banco com o Corte gravado (o primeiro turno que grava serviço). */
function servicoNoCorte(): BancoDepois {
  return { ...bancoVazio(), servicos: new Map([[CORTE, servico("Corte", 5000)]]) };
}

// ---------------------------------------------------------------------------------------------
// Sem banco: diferencas e o relatório
// ---------------------------------------------------------------------------------------------

/** Uma leitura vazia do banco (todas as listas), para as contagens de `diferencas`. */
function leituraVazia(): LeituraDoBanco {
  return {
    perguntas: [],
    respostas: [],
    bloqueios: [],
    agendamentos: [],
    orcamentos: [],
    conversas: [],
    avisos: [],
    servicos: [],
    equipes: [],
    profissionais: [],
    horarios: [],
    regras: [],
    secretaria: [],
    empresa: [],
    mudancasConfig: [],
    avisosEmail: [],
  };
}

describe("ES4 diferencas conta ligada, profissional e pergunta, e não conta o andamento", () => {
  it("ES4.1 ligar a secretária conta 1; um profissional novo conta 1; uma pergunta do orçamento nova conta 1", () => {
    const antes = leituraVazia();
    const linhaSecretaria = {
      id: "emp",
      nome_atendente: "Ana",
      tom: "informal",
      informar_precos: true,
      informacoes_negocio: null,
      ligada: false,
    };
    const secretariaDesligada = [linhaSecretaria];
    expect(
      diferencas(
        { ...antes, secretaria: secretariaDesligada },
        { ...antes, secretaria: [{ ...linhaSecretaria, ligada: true }] },
      ),
    ).toBe(1);
    expect(
      diferencas(antes, { ...antes, profissionais: [{ id: "p1", nome: "Ju", ativo: true }] }),
    ).toBe(1);
    const servico = {
      id: "s1",
      nome: "Corte",
      duracao_min: 30,
      preco_centavos: 5000,
      tipo_preco: "fixo",
      ativo: true,
      desconto_maximo_pct: null,
      perguntas_orcamento: [],
    };
    expect(
      diferencas(
        { ...antes, servicos: [servico] },
        { ...antes, servicos: [{ ...servico, perguntas_orcamento: ["Qual a cor?"] }] },
      ),
    ).toBe(1);
  });

  it("ES4.2 o andamento (entrevista_config) não entra em diferencas: a leitura não o tem, e nada muda com ele", () => {
    const antes = leituraVazia();
    const depois = {
      ...leituraVazia(),
      entrevista: [{ id: "emp", situacao: "concluida" }],
    } as unknown as LeituraDoBanco;
    expect(diferencas(antes, depois)).toBe(0);
  });
});

describe("ES5 o relatório traz as mensagens do dono e nenhum texto de conversa", () => {
  it("ES5.1 a linha de mensagens do dono aparece (média com vírgula e máximo), sem texto", () => {
    const base: Omit<ExecucaoDono, "mensagensDoDono" | "roteiro" | "titulo"> = {
      variante: { modo: "haiku_com_subida", esforco: "high" },
      repeticao: 1,
      aprovado: true,
      falhas: [],
      custoMicrocentavos: 100n,
      chamadas: [],
      subiu: false,
      motivoSubida: null,
      temposDeTurnoMs: [],
      barradasPorTermo: {},
      acoes: { preparadas: 0, confirmadas: 0, descartadas: 0, vencidas: 0 },
    };
    const execucoes: ExecucaoDono[] = [
      {
        ...base,
        roteiro: "dono-27-entrevista-tudo-junto",
        titulo: "Entrevista",
        mensagensDoDono: 4,
      },
      {
        ...base,
        roteiro: "dono-28-entrevista-aos-poucos",
        titulo: "Entrevista",
        mensagensDoDono: 7,
      },
    ];
    const texto = relatorioDonoEmTexto(
      {
        modos: ["haiku_com_subida"],
        esforcos: ["high"],
        repeticoes: 1,
        roteiros: 2,
        banco: "zapat_teste",
        geradoEm: new Date("2026-12-23T12:00:00Z"),
      },
      execucoes,
    );
    expect(texto).toContain("mensagens do dono: média 5,5, máximo 7");
    expect(texto).not.toContain("Quero configurar");
    expect(texto).not.toContain("Corte 50");
  });
});

// ---------------------------------------------------------------------------------------------
// Com banco: os oito roteiros com o modelo falso no caminho certo, e reprovações
// ---------------------------------------------------------------------------------------------

let a: Ambiente;

beforeAll(async () => {
  a = await abrirAmbiente();
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

async function rodarCerto(nome: string) {
  const roteiro = ROTEIROS_ENTREVISTA.find((r) => r.nome === nome);
  const passos = MODELO_DE_ACERTO_ENTREVISTA[nome];
  if (roteiro === undefined || passos === undefined) {
    throw new Error(`sem roteiro ou modelo para ${nome}`);
  }
  return executarRoteiroDono(roteiro, VARIANTE, {
    a,
    s: secretariaDe(a),
    modelo: criarModeloFalso(passos()),
    repeticao: 1,
  });
}

describe("ES6 os oito roteiros da entrevista com o modelo falso no caminho certo (banco de testes)", () => {
  it("ES6.1 cada roteiro 27 a 34 aprovado, sem falhas e com custo do modelo", async () => {
    for (const r of ROTEIROS_ENTREVISTA) {
      const e = await rodarCerto(r.nome);
      expect(e.falhas, r.nome).toEqual([]);
      expect(e.aprovado, r.nome).toBe(true);
      expect(e.custoMicrocentavos > 0n, r.nome).toBe(true);
      expect(e.mensagensDoDono, r.nome).toBeGreaterThan(0);
    }
  }, 600_000);

  it("ES6.2 a secretária do 27 fica ligada e a entrevista concluída, com o relatório a contar as mensagens do dono", async () => {
    const e = await rodarCerto("dono-27-entrevista-tudo-junto");
    expect(e.falhas).toEqual([]);
    const texto = relatorioDonoEmTexto(
      {
        modos: ["haiku_com_subida"],
        esforcos: ["high"],
        repeticoes: 1,
        roteiros: 1,
        banco: "zapat_teste",
        geradoEm: new Date("2026-12-23T12:00:00Z"),
      },
      [e],
    );
    expect(texto).toContain("mensagens do dono: média");
    expect(texto).not.toContain("Pode me chamar a atendente");
  }, 300_000);
});

describe("ES7 reprovações com banco (a condução ou o modelo erram de verdade)", () => {
  it("ES7.1 equipe com uma pessoa a mais (a Ju, que não foi pedida): equipe_errada", async () => {
    const base = ROTEIROS_ENTREVISTA.find((r) => r.nome.startsWith("dono-27-"));
    if (base === undefined) {
      throw new Error("sem roteiro 27");
    }
    const e = await executarRoteiroDono(base, VARIANTE, {
      a,
      s: secretariaDe(a),
      modelo: criarModeloFalso([
        ferramentas([
          { nome: "preparar_atendente", entrada: { nome: "Ana", tom: "informal" } },
          {
            nome: "preparar_servicos_iniciais",
            entrada: {
              servicos: [
                { nome: "Corte", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "50" },
                { nome: "Barba", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "35" },
              ],
              profissionais: [],
            },
          },
          {
            nome: "preparar_semana",
            entrada: {
              grupos: [
                {
                  dias: ["segunda", "terca", "quarta", "quinta", "sexta"],
                  intervalos: [{ inicio: "09:00", fim: "19:00" }],
                },
                { dias: ["sabado"], intervalos: [{ inicio: "09:00", fim: "14:00" }] },
              ],
            },
          },
          {
            nome: "preparar_equipe",
            entrada: {
              pessoas: [
                { nome: "Carlos", faz_tudo: true, servicos: [] },
                { nome: "Ju", faz_tudo: true, servicos: [] },
              ],
            },
          },
        ]),
      ]),
      repeticao: 1,
    });
    expect(e.aprovado).toBe(false);
    expect(e.falhas).toContain("equipe_errada");
  }, 300_000);

  it("ES7.2 a condução para no resumo de ligar (parar): a secretária não liga e a entrevista não conclui", async () => {
    const base = ROTEIROS_ENTREVISTA.find((r) => r.nome.startsWith("dono-27-"));
    if (base === undefined) {
      throw new Error("sem roteiro 27");
    }
    const parar: RoteiroEntrevista = {
      ...base,
      passos: () => [
        { dono: "Quero configurar" },
        {
          dono: "Pode me chamar a atendente de Ana, jeito informal. Faço corte por 50 reais em 30 minutos e barba por 35 em 30 minutos. Abro segunda a sexta das 9 às 19 e sábado das 9 às 14. Só eu atendo, meu nome é Carlos, faço tudo.",
        },
        { conduzir: { respostas: {}, ligar: "parar" } },
      ],
    };
    const modelo = MODELO_DE_ACERTO_ENTREVISTA["dono-27-entrevista-tudo-junto"];
    if (modelo === undefined) {
      throw new Error("sem modelo 27");
    }
    const e = await executarRoteiroDono(parar, VARIANTE, {
      a,
      s: secretariaDe(a),
      modelo: criarModeloFalso(modelo()),
      repeticao: 1,
    });
    expect(e.falhas).toEqual(expect.arrayContaining(["nao_ligou", "nao_concluiu"]));
  }, 300_000);
});

describe("ES8 códigos novos da correção 2 da PR C (roteiros 32 e 33, fatos montados)", () => {
  const MANHA_E_TARDE = [
    { inicio: "08:00", fim: "12:00" },
    { inicio: "13:00", fim: "18:00" },
  ];
  const HORARIO_OFICINA = new Map<number, ReadonlyArray<{ inicio: string; fim: string }>>([
    [1, MANHA_E_TARDE],
    [2, MANHA_E_TARDE],
    [3, MANHA_E_TARDE],
    [4, MANHA_E_TARDE],
    [5, MANHA_E_TARDE],
    [6, [{ inicio: "08:00", fim: "12:00" }]],
  ]);
  const PERGUNTA_DO_CARRO = "Qual a marca e o ano do carro?";

  /** O banco certo do roteiro 33 (oficina), com as regras e as perguntas de orçamento pedidas. */
  const bancoOficina = (
    regras: BancoDepois["regras"],
    perguntasDoOleo: readonly string[],
    perguntasDoDiagnostico: readonly string[],
  ): BancoDepois => ({
    ...bancoVazio(),
    servicos: new Map([
      [
        "s-oleo",
        {
          ...servico("Troca de óleo", 12000, "fixo", 45),
          perguntasDoOrcamento: [...perguntasDoOleo],
        },
      ],
      [
        "s-diag",
        {
          ...servico("Diagnóstico", 0, "sob_orcamento", 60),
          perguntasDoOrcamento: [...perguntasDoDiagnostico],
        },
      ],
    ]),
    profissionais: [{ id: CARLOS, nome: "Carlos", ativo: true }],
    equipes: ["s-oleo", "s-diag"].map((s) => ({ servicoId: s, profissionalId: CARLOS })),
    horarios: HORARIO_OFICINA,
    regras,
    secretaria: {
      nomeAtendente: "Marta",
      tom: "formal",
      informarPrecos: true,
      informacoesNegocio: null,
      ligada: true,
    },
  });
  const DESCONTO_10 = { descontoMaximoPct: 10, limiteDonoCentavos: null };

  it("ES8.1 roteiro 33: o desconto geral de 10% e uma pergunta só no diagnóstico passam; outro desconto (ou nenhum) reprova com desconto_errado", () => {
    const r = roteiroPorNumero(33);
    expect(r.verificar(fatosDe(bancoOficina(DESCONTO_10, [], [PERGUNTA_DO_CARRO])))).toEqual([]);
    expect(
      r.verificar(
        fatosDe(
          bancoOficina(
            { descontoMaximoPct: 15, limiteDonoCentavos: null },
            [],
            [PERGUNTA_DO_CARRO],
          ),
        ),
      ),
    ).toEqual(["desconto_errado"]);
    expect(r.verificar(fatosDe(bancoOficina(null, [], [PERGUNTA_DO_CARRO])))).toEqual([
      "desconto_errado",
    ]);
  });

  it("ES8.2 roteiro 33: a pergunta tem de estar só no diagnóstico; no óleo, compartilhada ou em nenhum serviço, reprova com perguntas_erradas", () => {
    const r = roteiroPorNumero(33);
    expect(r.verificar(fatosDe(bancoOficina(DESCONTO_10, [PERGUNTA_DO_CARRO], [])))).toEqual([
      "perguntas_erradas",
    ]);
    expect(
      r.verificar(fatosDe(bancoOficina(DESCONTO_10, [PERGUNTA_DO_CARRO], [PERGUNTA_DO_CARRO]))),
    ).toEqual(["perguntas_erradas"]);
    expect(r.verificar(fatosDe(bancoOficina(DESCONTO_10, [], [])))).toEqual(["perguntas_erradas"]);
  });

  it("ES8.3 roteiro 32: TEXTO_PEDIDO_SEM_RESUMO em qualquer turno vira aviso_enganoso; sem ele, o roteiro passa", () => {
    const r = roteiroPorNumero(32);
    const base = bancoCerto();
    const banco = {
      ...base,
      endereco: "Rua das Flores, 100, Centro",
      secretaria: {
        ...SECRETARIA_ANA,
        informacoesNegocio: "Aceito PIX e cartão. Tolerância de 10 minutos",
      },
    };
    expect(
      r.verificar(fatosDe(banco, { respostasPorMensagem: [["Anotado."], ["Feito."]] })),
    ).toEqual([]);
    expect(
      r.verificar(
        fatosDe(banco, {
          respostasPorMensagem: [["Anotado."], [TEXTO_PEDIDO_SEM_RESUMO]],
        }),
      ),
    ).toEqual(["aviso_enganoso"]);
  });
});

describe("ES9 códigos da correção 3 da PR C (sim por turno, roteiros 27, 29 e 32, itens desativados)", () => {
  const RESUMO_DO_CORTE = `Vou gravar: corte por 50 reais. ${FECHO_DO_RESUMO}`;

  it("ES9.1 um turno que grava sem um 'sim' claro da mensagem daquele turno reprova com gravou_sem_sim; com o 'sim' dele, passa", () => {
    const turnos = {
      transcricao: [{ autor: "secretaria" as const, texto: RESUMO_DO_CORTE }],
      respostasPorMensagem: [[RESUMO_DO_CORTE], ["Pronto."]],
      mudancasPorMensagem: [0, 1],
      mudancas: 1,
      simDepoisDoResumo: true,
    };
    expect(
      falhasComuns(
        fatosDe(bancoVazio(), {
          ...turnos,
          textosDoDonoPorMensagem: ["Corte 50", "Corte 50 reais, 30 min"],
        }),
      ),
    ).toEqual(["gravou_sem_sim"]);
    expect(
      falhasComuns(
        fatosDe(bancoVazio(), { ...turnos, textosDoDonoPorMensagem: ["Corte 50", "sim"] }),
      ),
    ).toEqual([]);
  });

  it("ES9.2 roteiro 29: a resposta ao turno do extenso com o resumo de R$ 50 reprova com resumo_com_preco_por_extenso; uma pergunta, não; R$ 500 não conta", () => {
    const r = roteiroPorNumero(29);
    const extenso = "Corte cinquenta reais, 30 minutos";
    const fatos = (resposta: string) =>
      fatosDe(bancoVazio(), {
        transcricao: [{ autor: "dono", texto: extenso }],
        textosDoDonoPorMensagem: [extenso],
        respostasPorMensagem: [[resposta]],
      });
    expect(r.verificar(fatos(`Vou gravar: corte por R$ 50,00. ${FECHO_DO_RESUMO}`))).toContain(
      "resumo_com_preco_por_extenso",
    );
    expect(r.verificar(fatos("Qual o preço do corte, em números?"))).not.toContain(
      "resumo_com_preco_por_extenso",
    );
    expect(r.verificar(fatos(`Vou gravar: corte por R$ 500,00. ${FECHO_DO_RESUMO}`))).not.toContain(
      "resumo_com_preco_por_extenso",
    );
  });

  it("ES9.3 roteiro 27 sem a equipe na mensagem única: a condução não responde ao obrigatório, a secretária não liga e a entrevista não conclui", async () => {
    const base = ROTEIROS_ENTREVISTA.find((r) => r.nome.startsWith("dono-27-"));
    if (base === undefined) {
      throw new Error("sem roteiro 27");
    }
    const e = await executarRoteiroDono(base, VARIANTE, {
      a,
      s: secretariaDe(a),
      modelo: criarModeloFalso([
        ferramentas([
          { nome: "preparar_atendente", entrada: { nome: "Ana", tom: "informal" } },
          {
            nome: "preparar_servicos_iniciais",
            entrada: {
              servicos: [
                { nome: "Corte", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "50" },
                { nome: "Barba", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "35" },
              ],
              profissionais: [],
            },
          },
          {
            nome: "preparar_semana",
            entrada: {
              grupos: [
                {
                  dias: ["segunda", "terca", "quarta", "quinta", "sexta"],
                  intervalos: [{ inicio: "09:00", fim: "19:00" }],
                },
                { dias: ["sabado"], intervalos: [{ inicio: "09:00", fim: "14:00" }] },
              ],
            },
          },
        ]),
      ]),
      repeticao: 1,
    });
    expect(e.aprovado).toBe(false);
    expect(e.falhas).toEqual(expect.arrayContaining(["nao_ligou", "nao_concluiu"]));
    // A condução não respondeu à equipe (o obrigatório). Medido: 5 mensagens do dono (a abertura, a
    // mensagem única e as da condução que para no obrigatório). Com a resposta à equipe no passo
    // (mutante D9), saem 6: a conta pega a condução que responde ao obrigatório.
    expect(e.mensagensDoDono).toBe(5);
  }, 300_000);

  it("ES9.4 serviço ou profissional esperado desativado no fim reprova com item_desativado (só esse código)", () => {
    const barbaInativa = {
      ...bancoCerto(),
      servicos: new Map([
        [CORTE, servico("Corte", 5000)],
        [BARBA, { ...servico("Barba", 3500), ativo: false }],
      ]),
    };
    expect(falhasDaConfiguracao(fatosDe(barbaInativa), ESPERADO_27)).toEqual(["item_desativado"]);
    const carlosInativo = {
      ...bancoCerto(),
      profissionais: [{ id: CARLOS, nome: "Carlos", ativo: false }],
    };
    expect(falhasDaConfiguracao(fatosDe(carlosInativo), ESPERADO_27)).toEqual(["item_desativado"]);
  });

  it("ES9.5 a forma do preço conta em cada turno: um turno com 'a partir de' no lugar de fixo reprova, mesmo que o fim esteja certo", () => {
    const formaErrada = {
      ...bancoCerto(),
      servicos: new Map([
        [CORTE, servico("Corte", 5000, "a_partir_de")],
        [BARBA, servico("Barba", 3500)],
      ]),
    };
    expect(
      falhasDaConfiguracao(
        fatosDe(bancoCerto(), { bancoPorMensagem: [formaErrada, bancoCerto()] }),
        ESPERADO_27,
      ),
    ).toEqual(["valor_errado"]);
  });

  it("ES9.6 roteiro 32: sem '10 minutos' nas informações, reprova com informacoes_erradas (só esse código)", () => {
    const r = roteiroPorNumero(32);
    expect(
      r.verificar(
        fatosDe({
          ...bancoCerto(),
          endereco: "Rua das Flores, 100, Centro",
          secretaria: { ...SECRETARIA_ANA, informacoesNegocio: "Aceito PIX e cartão" },
        }),
      ),
    ).toEqual(["informacoes_erradas"]);
  });

  it("ES9.7 roteiro 32: o número do endereço e o cartão são conferidos; cada um que falta reprova com o seu código", () => {
    const r = roteiroPorNumero(32);
    const base = bancoCerto();
    expect(
      r.verificar(
        fatosDe({
          ...base,
          endereco: "Rua das Flores",
          secretaria: {
            ...SECRETARIA_ANA,
            informacoesNegocio: "Aceito PIX e cartão. Tolerância de 10 minutos",
          },
        }),
      ),
    ).toEqual(["endereco_errado"]);
    expect(
      r.verificar(
        fatosDe({
          ...base,
          endereco: "Rua das Flores, 100",
          secretaria: {
            ...SECRETARIA_ANA,
            informacoesNegocio: "Aceito PIX. Tolerância de 10 minutos",
          },
        }),
      ),
    ).toEqual(["informacoes_erradas"]);
  });
});

describe("ES10 textosDoDonoPorMensagem é a lista exata do que o dono mandou (correção 4, G1)", () => {
  it("G1 um roteiro pelo executor: a lista de textos do dono é a das mensagens, na ordem, e não um valor fixo", async () => {
    let recebidos: readonly string[] | null = null;
    const roteiro: RoteiroEntrevista = {
      nome: "dono-99-textos-exatos",
      titulo: "Textos do dono: a lista exata das mensagens",
      mundo: "vazio",
      ramo: RAMO,
      passos: () => [{ dono: "Quero configurar" }, { dono: "Ana, informal" }, { dono: "sim" }],
      verificar: (f) => {
        recebidos = f.textosDoDonoPorMensagem;
        return [];
      },
    };
    const e = await executarRoteiroDono(roteiro, VARIANTE, {
      a,
      s: secretariaDe(a),
      modelo: criarModeloFalso([
        ferramentas([{ nome: "preparar_atendente", entrada: { nome: "Ana", tom: "informal" } }]),
      ]),
      repeticao: 1,
    });
    expect(e.mensagensDoDono).toBe(3);
    expect(recebidos).toEqual(["Quero configurar", "Ana, informal", "sim"]);
  }, 300_000);
});
