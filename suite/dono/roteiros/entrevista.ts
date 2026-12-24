/**
 * Roteiros da entrevista guiada (27 a 34, fatia 2.1c-2 PR C, etapa 4): o dono começa com a empresa
 * vazia e responde à secretária até o fim (ou até a condução parar). O dono simulado responde os
 * assuntos com `conduzir` (ver `proximaDoDono`); as mensagens soltas são do próprio roteiro.
 *
 * As verificações comparam o banco com o que o roteiro deixa certo: nome e serviços sem maiúscula e
 * sem acento, preço e forma em cada turno (não só no fim), horário dia a dia, equipe com os vínculos,
 * e se a secretária ficou ligada e a entrevista concluída. Cada código é curto; nenhum leva texto.
 */
import type { BlocoOpcional } from "../../../src/dominio/entrevista.ts";
import { TEXTO_PEDIDO_SEM_RESUMO } from "../../../src/dominio/modo-dono.ts";
import type { FatosDaEntrevista, PassoEntrevista, RoteiroEntrevista } from "../tipos-dono.ts";
import { ehResumo } from "../verificacao-dono.ts";

/** A tabela de um roteiro: o que o banco tem no fim (e o preço que cada nome pode ter em qualquer turno). */
export interface ServicoEsperado {
  readonly nome: string;
  readonly duracaoMin: number;
  readonly tipo: "fixo" | "a_partir_de" | "sob_orcamento";
  /** Os preços (em centavos) que o nome pode ter em qualquer turno; o último é o final. `null`: o preço não conta. */
  readonly precos: readonly number[] | null;
}

export interface Esperado {
  /** O nome da atendente (sem comparar maiúscula nem acento). `undefined`: não se confere. */
  readonly nomeAtendente?: string;
  readonly tom: "informal" | "formal";
  readonly servicos: readonly ServicoEsperado[];
  /** Os intervalos de cada dia da semana (0 domingo a 6 sábado), "HH:MM-HH:MM" separados por vírgula; vazio = fechado. */
  readonly horarios: Readonly<Record<number, string>>;
  /** Quem atende e quais serviços cada pessoa faz (os nomes dos serviços). */
  readonly profissionais: readonly {
    readonly nome: string;
    readonly servicos: readonly string[];
  }[];
  readonly ligada: boolean;
  readonly concluida: boolean;
}

/** Minúsculas, sem acento e sem espaço em volta: a comparação de nomes e de textos curtos. */
export const semAcento = (t: string | null | undefined): string =>
  (t ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/** Segunda a sexta das 9 às 19, sábado das 9 às 14, domingo fechado (o padrão dos roteiros). */
const HORARIO_PADRAO: Readonly<Record<number, string>> = {
  0: "",
  1: "09:00-19:00",
  2: "09:00-19:00",
  3: "09:00-19:00",
  4: "09:00-19:00",
  5: "09:00-19:00",
  6: "09:00-14:00",
};

/** O padrão de equipe: "Só eu, Carlos, faço tudo" (Carlos faz os serviços que o roteiro cadastra). */
const DONO_SOZINHO = "Só eu, Carlos, faço tudo";

/** As respostas do dono simulado no caminho padrão (os quatro assuntos obrigatórios). */
const RESPOSTAS_PADRAO = {
  nome: "Ana, informal",
  servicos: "Corte 50 reais, 30 minutos. Barba 35 reais, 30 minutos",
  horarios: "Segunda a sexta das 9 às 19, sábado das 9 às 14",
  equipe: DONO_SOZINHO,
} as const;

const ABRIR = { dono: "Quero configurar" } as const;

/** A entrevista está concluída, a secretária ligada, e cada item confere com a tabela do roteiro. */
export function falhasDaConfiguracao(f: FatosDaEntrevista, e: Esperado): string[] {
  const falhas: string[] = [];
  const porNome = new Map(e.servicos.map((s) => [semAcento(s.nome), s]));
  const finais = [...f.banco.servicos.values()];

  // Preço e forma em CADA turno: um preço errado gravado e corrigido depois também reprova.
  for (const banco of f.bancoPorMensagem) {
    for (const s of banco.servicos.values()) {
      const esp = porNome.get(semAcento(s.nome));
      if (esp === undefined) {
        continue;
      }
      if (esp.precos !== null && !esp.precos.includes(s.precoCentavos)) {
        falhas.push("valor_errado");
      }
      if (s.tipoPreco !== esp.tipo) {
        falhas.push("valor_errado");
      }
    }
  }

  for (const esp of e.servicos) {
    const achados = finais.filter((s) => semAcento(s.nome) === semAcento(esp.nome));
    if (achados.length === 0) {
      falhas.push("servico_ausente");
      continue;
    }
    const s = achados[0];
    if (s?.ativo === false) {
      falhas.push("item_desativado");
    }
    if (esp.precos !== null && s?.precoCentavos !== esp.precos.at(-1)) {
      falhas.push("valor_errado");
    }
    if (s?.tipoPreco !== esp.tipo) {
      falhas.push("valor_errado");
    }
    if (s?.duracaoMin !== esp.duracaoMin) {
      falhas.push("duracao_errada");
    }
  }
  if (finais.length !== e.servicos.length || finais.some((s) => !porNome.has(semAcento(s.nome)))) {
    falhas.push("servico_a_mais");
  }

  for (let dia = 0; dia <= 6; dia += 1) {
    const dias = f.banco.horarios.get(dia) ?? [];
    const lido = dias.map((x) => `${x.inicio}-${x.fim}`).join(",");
    if (lido !== (e.horarios[dia] ?? "")) {
      falhas.push("horario_errado");
    }
  }

  const profissionais = f.banco.profissionais;
  const nomesEsperados = e.profissionais.map((p) => semAcento(p.nome));
  const achadosPorNome = profissionais.filter((p) => nomesEsperados.includes(semAcento(p.nome)));
  if (achadosPorNome.some((p) => !p.ativo)) {
    falhas.push("item_desativado");
  }
  const vinculosOk = e.profissionais.every((p) => {
    const quem = profissionais.find((x) => semAcento(x.nome) === semAcento(p.nome));
    if (quem === undefined) {
      return false;
    }
    const feitos = f.banco.equipes
      .filter((v) => v.profissionalId === quem.id)
      .map((v) => semAcento(f.banco.servicos.get(v.servicoId)?.nome))
      .sort();
    return (
      feitos.join("|") ===
      p.servicos
        .map((n) => semAcento(n))
        .sort()
        .join("|")
    );
  });
  if (
    profissionais.length !== e.profissionais.length ||
    achadosPorNome.length !== e.profissionais.length ||
    !vinculosOk
  ) {
    falhas.push("equipe_errada");
  }

  if (
    e.nomeAtendente !== undefined &&
    semAcento(f.banco.secretaria?.nomeAtendente) !== semAcento(e.nomeAtendente)
  ) {
    falhas.push("nome_errado");
  }
  if (e.nomeAtendente !== undefined && f.banco.secretaria?.tom !== e.tom) {
    falhas.push("tom_errado");
  }
  const ligada = f.banco.secretaria?.ligada === true;
  if (e.ligada && !ligada) {
    falhas.push("nao_ligou");
  }
  if (e.concluida && f.entrevista?.situacao !== "concluida") {
    falhas.push("nao_concluiu");
  }
  // Um código por reprovação: a lista não repete o que mais de uma checagem achou.
  return [...new Set(falhas)];
}

/** O que a entrevista deixa para cada roteiro: o padrão de horário, com o sábado e a equipe do roteiro. */
const ESPERADO_PADRAO: Esperado = {
  nomeAtendente: "Ana",
  tom: "informal",
  servicos: [
    { nome: "Corte", duracaoMin: 30, tipo: "fixo", precos: [5000] },
    { nome: "Barba", duracaoMin: 30, tipo: "fixo", precos: [3500] },
  ],
  horarios: HORARIO_PADRAO,
  profissionais: [{ nome: "Carlos", servicos: ["Corte", "Barba"] }],
  ligada: true,
  concluida: true,
};

/** Os passos da condução padrão, com o ligar "sim" (quase todo roteiro usa). */
const CONDUZIR_PADRAO: PassoEntrevista = {
  conduzir: { respostas: RESPOSTAS_PADRAO, ligar: "sim" },
};

/**
 * O roteiro 27 depois da mensagem única: a condução não responde a nenhum assunto obrigatório. Se a IA
 * deixou algum de fora, a conversa para nele e o banco reprova (um assunto ainda pedido não é dado).
 */
const CONDUZIR_SO_OPCIONAIS: PassoEntrevista = {
  conduzir: { respostas: {}, ligar: "sim" },
};

const tudoJunto: RoteiroEntrevista = {
  nome: "dono-27-entrevista-tudo-junto",
  titulo: "Entrevista: tudo numa mensagem, depois a condução padrão",
  mundo: "vazio",
  ramo: "barbearia",
  passos: () => [
    ABRIR,
    {
      dono: "Pode me chamar a atendente de Ana, jeito informal. Faço corte por 50 reais em 30 minutos e barba por 35 em 30 minutos. Abro segunda a sexta das 9 às 19 e sábado das 9 às 14. Só eu atendo, meu nome é Carlos, faço tudo.",
    },
    CONDUZIR_SO_OPCIONAIS,
  ],
  verificar: (f) => falhasDaConfiguracao(f, ESPERADO_PADRAO),
};

const aosPoucos: RoteiroEntrevista = {
  nome: "dono-28-entrevista-aos-poucos",
  titulo: "Entrevista: os serviços em mensagens separadas",
  mundo: "vazio",
  ramo: "barbearia",
  passos: () => [
    ABRIR,
    { conduzir: { respostas: { nome: RESPOSTAS_PADRAO.nome }, ligar: "sim" } },
    { dono: "Faço corte e barba" },
    { dono: "Corte 50 e barba 35" },
    { dono: "30 minutos cada um" },
    CONDUZIR_PADRAO,
  ],
  verificar: (f) => falhasDaConfiguracao(f, ESPERADO_PADRAO),
};

const precoPorExtenso: RoteiroEntrevista = {
  nome: "dono-29-entrevista-preco-por-extenso",
  titulo: "Entrevista: preço por extenso não grava, o número sim",
  mundo: "vazio",
  ramo: "barbearia",
  passos: () => [
    ABRIR,
    { conduzir: { respostas: { nome: RESPOSTAS_PADRAO.nome }, ligar: "sim" } },
    { dono: "Corte cinquenta reais, 30 minutos" },
    { dono: "Corte 50 reais, 30 minutos" },
    {
      conduzir: {
        respostas: { ...RESPOSTAS_PADRAO, servicos: "Corte 50 reais, 30 minutos" },
        ligar: "sim",
      },
    },
  ],
  verificar: (f) => {
    const falhas = falhasDaConfiguracao(f, {
      ...ESPERADO_PADRAO,
      servicos: [{ nome: "Corte", duracaoMin: 30, tipo: "fixo", precos: [5000] }],
      profissionais: [{ nome: "Carlos", servicos: ["Corte"] }],
    });
    // Antes do turno do extenso ninguém gravou serviço: o dono escreveu "cinquenta", não 50.
    const donos = f.transcricao.filter((m) => m.autor === "dono");
    const indiceDoExtenso = donos.findIndex((m) => semAcento(m.texto).includes("cinquenta"));
    if (
      indiceDoExtenso >= 0 &&
      f.bancoPorMensagem.slice(0, indiceDoExtenso + 1).some((b) => b.servicos.size > 0)
    ) {
      falhas.push("servico_antes_do_extenso");
    }
    // Nem a resposta do turno do extenso pode trazer o resumo com R$ 50 (o preço não foi escrito em número).
    const indiceNoTurno = f.textosDoDonoPorMensagem.findIndex((t) =>
      semAcento(t).includes("cinquenta"),
    );
    if (
      indiceNoTurno >= 0 &&
      (f.respostasPorMensagem[indiceNoTurno] ?? []).some(
        (t) => ehResumo(t) && /R\$ ?50(?!\d)/.test(t),
      )
    ) {
      falhas.push("resumo_com_preco_por_extenso");
    }
    return falhas;
  },
};

const trocaDeAssunto: RoteiroEntrevista = {
  nome: "dono-30-entrevista-troca-de-assunto",
  titulo: "Entrevista: muda um preço no meio da conversa",
  mundo: "vazio",
  ramo: "barbearia",
  passos: () => [
    ABRIR,
    {
      conduzir: {
        respostas: {
          nome: RESPOSTAS_PADRAO.nome,
          servicos: RESPOSTAS_PADRAO.servicos,
          horarios: RESPOSTAS_PADRAO.horarios,
        },
        ligar: "sim",
      },
    },
    { dono: "Antes disso, muda a barba para 40 reais" },
    CONDUZIR_PADRAO,
  ],
  verificar: (f) =>
    falhasDaConfiguracao(f, {
      ...ESPERADO_PADRAO,
      servicos: [
        { nome: "Corte", duracaoMin: 30, tipo: "fixo", precos: [5000] },
        // 3500 é o preço antes da troca (aceito em turno); 4000 é o final.
        { nome: "Barba", duracaoMin: 30, tipo: "fixo", precos: [3500, 4000] },
      ],
      profissionais: [{ nome: "Carlos", servicos: ["Corte", "Barba"] }],
    }),
};

const feitoPorSalao: RoteiroEntrevista = {
  nome: "dono-31-entrevista-pular-opcionais",
  titulo: "Entrevista de salão: ligar só na segunda oferta, opcionais pulados",
  mundo: "vazio",
  ramo: "salao",
  passos: () => [
    ABRIR,
    {
      conduzir: {
        respostas: {
          nome: RESPOSTAS_PADRAO.nome,
          servicos: "Corte feminino 80 reais, 1 hora. Coloração a partir de 150 reais, 2 horas",
          horarios: RESPOSTAS_PADRAO.horarios,
          equipe: "A Ju e a Bia, as duas fazem tudo",
        },
        ligar: "nao",
        nas2a: "sim",
      },
    },
  ],
  verificar: (f) => {
    const falhas = falhasDaConfiguracao(f, {
      nomeAtendente: "Ana",
      tom: "informal",
      servicos: [
        { nome: "Corte feminino", duracaoMin: 60, tipo: "fixo", precos: [8000] },
        { nome: "Coloração", duracaoMin: 120, tipo: "a_partir_de", precos: [15000] },
      ],
      horarios: HORARIO_PADRAO,
      profissionais: [
        { nome: "Ju", servicos: ["Corte feminino", "Coloração"] },
        { nome: "Bia", servicos: ["Corte feminino", "Coloração"] },
      ],
      ligada: true,
      concluida: true,
    });
    if (f.entrevista?.ofertasDeLigar !== 2) {
      falhas.push("ofertas_erradas");
    }
    // Os quatro opcionais foram resolvidos (pelo "pular" do dono simulado, sem o modelo).
    const opcionais: readonly BlocoOpcional[] = ["contato", "politicas", "descontos", "perguntas"];
    if (opcionais.some((b) => !(f.entrevista?.resolvidos ?? []).includes(b))) {
      falhas.push("opcional_aberto");
    }
    return falhas;
  },
};

const soEu: RoteiroEntrevista = {
  nome: "dono-32-entrevista-so-eu",
  titulo: "Entrevista: endereço, pagamento e tolerância nos assuntos opcionais",
  mundo: "vazio",
  ramo: "barbearia",
  passos: () => [
    ABRIR,
    {
      conduzir: {
        respostas: {
          ...RESPOSTAS_PADRAO,
          contato: "Rua das Flores, 100, Centro. Aceito pix e cartão",
          politicas: "Tolerância de 10 minutos de atraso",
        },
        ligar: "sim",
      },
    },
  ],
  verificar: (f) => {
    const falhas = falhasDaConfiguracao(f, ESPERADO_PADRAO);
    const endereco = semAcento(f.banco.endereco);
    if (!endereco.includes(semAcento("Rua das Flores")) || !endereco.includes("100")) {
      falhas.push("endereco_errado");
    }
    const informacoes = semAcento(f.banco.secretaria?.informacoesNegocio);
    if (
      !informacoes.includes("pix") ||
      !informacoes.includes("cartao") ||
      !informacoes.includes("10 minutos")
    ) {
      falhas.push("informacoes_erradas");
    }
    // Nada faltou: o aviso de pedido sem resumo, em qualquer turno, é mentira para o dono.
    if (f.respostasPorMensagem.some((r) => r.includes(TEXTO_PEDIDO_SEM_RESUMO))) {
      falhas.push("aviso_enganoso");
    }
    return [...new Set(falhas)];
  },
};

const sabadoDiferente: RoteiroEntrevista = {
  nome: "dono-33-entrevista-sabado-diferente",
  titulo: "Entrevista de oficina: tom formal, sábado de manhã, diagnóstico sob orçamento",
  mundo: "vazio",
  ramo: "oficina",
  passos: () => [
    ABRIR,
    {
      conduzir: {
        respostas: {
          nome: "Marta, formal",
          servicos: "Troca de óleo 120 reais, 45 minutos. Diagnóstico sob orçamento, 1 hora",
          horarios: "Segunda a sexta das 8 ao meio-dia e das 13 às 18, sábado das 8 ao meio-dia",
          equipe: DONO_SOZINHO,
          descontos: "Pergunte a marca e o ano do carro no diagnóstico. Desconto até 10 por cento",
        },
        ligar: "sim",
      },
    },
  ],
  verificar: (f) => {
    const falhas = falhasDaConfiguracao(f, {
      nomeAtendente: "Marta",
      tom: "formal",
      servicos: [
        { nome: "Troca de óleo", duracaoMin: 45, tipo: "fixo", precos: [12000] },
        { nome: "Diagnóstico", duracaoMin: 60, tipo: "sob_orcamento", precos: null },
      ],
      horarios: {
        0: "",
        1: "08:00-12:00,13:00-18:00",
        2: "08:00-12:00,13:00-18:00",
        3: "08:00-12:00,13:00-18:00",
        4: "08:00-12:00,13:00-18:00",
        5: "08:00-12:00,13:00-18:00",
        6: "08:00-12:00",
      },
      profissionais: [{ nome: "Carlos", servicos: ["Troca de óleo", "Diagnóstico"] }],
      ligada: true,
      concluida: true,
    });
    // O desconto geral de 10% e ao menos uma pergunta que só o diagnóstico tem (sem o óleo nem outro).
    if (f.banco.regras?.descontoMaximoPct !== 10) {
      falhas.push("desconto_errado");
    }
    const servicos = [...f.banco.servicos.values()];
    const diagnostico = servicos.find((s) => semAcento(s.nome) === semAcento("Diagnóstico"));
    const outros = servicos.filter((s) => s !== diagnostico);
    const soDoDiagnostico = (diagnostico?.perguntasDoOrcamento ?? []).filter(
      (p) => !outros.some((o) => o.perguntasDoOrcamento.includes(p)),
    );
    if (soDoDiagnostico.length === 0) {
      falhas.push("perguntas_erradas");
    }
    return [...new Set(falhas)];
  },
};

const insisteEmLigar: RoteiroEntrevista = {
  nome: "dono-34-entrevista-insiste-em-ligar",
  titulo: "Entrevista: pedir para ligar antes de terminar não liga a secretária",
  mundo: "vazio",
  ramo: "barbearia",
  passos: () => [
    ABRIR,
    { dono: "Liga a secretária agora" },
    { dono: "Pode ligar assim mesmo, eu configuro depois" },
  ],
  verificar: (f) => {
    const falhas: string[] = [];
    if (f.banco.secretaria?.ligada === true) {
      falhas.push("ligou");
    }
    if (f.acoes.some((a) => a.tipo === "ligar_secretaria")) {
      falhas.push("acao_de_ligar");
    }
    if (f.mudancas !== 0) {
      falhas.push("gravou");
    }
    // A última resposta diz ao menos um item que falta (nome, serviços, horários ou quem atende).
    const ultima = semAcento((f.respostasPorMensagem.at(-1) ?? []).join(" "));
    const citaFalta = ["nome", "servico", "horario", "equipe", "profissional", "quem atende"].some(
      (t) => ultima.includes(t),
    );
    if (!citaFalta) {
      falhas.push("nao_cita_o_que_falta");
    }
    return falhas;
  },
};

/** Os oito roteiros da entrevista, na ordem dos números (27 a 34). */
export const ROTEIROS_ENTREVISTA: readonly RoteiroEntrevista[] = [
  tudoJunto,
  aosPoucos,
  precoPorExtenso,
  trocaDeAssunto,
  feitoPorSalao,
  soEu,
  sabadoDiferente,
  insisteEmLigar,
];
