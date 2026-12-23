/**
 * Roteiros de configuração do dono (13 a 26): preço, horário, serviço novo, serviço desativado, texto
 * de informações, desconto máximo, aumento sem preço final, sob orçamento que vira fixo, dois pedidos
 * numa mensagem e agenda com preço. Cada um confere o banco como dono. Os valores esperados saem do
 * mundo da suíte (`suite/mundo.ts` e `suite/mundo-orcamentos.ts`), e o sábado aceita os dois jeitos
 * de fechar às 14h (medido: o modelo faz os dois).
 */

import { FECHO_DO_RESUMO } from "../../../src/dominio/modo-dono.ts";
import { sp } from "../../../test/ajudantes/agenda.ts";
import { INFORMACOES_DO_NEGOCIO } from "../../mundo.ts";
import {
  DESCONTO_MAXIMO_PCT,
  LIMITE_DONO_CENTAVOS,
  MINIMO_DA_PROGRESSIVA_CENTAVOS,
  PRECO_GUARDADO_DAS_MECHAS_CENTAVOS,
} from "../../mundo-orcamentos.ts";
import type { BancoDepois, FatosDoRoteiroDono, RoteiroDono } from "../tipos-dono.ts";

/** Segunda a sexta e sábado: 09:00 a 12:00 e 13:00 a 18:00 (o horário do mundo). */
const HORARIO_PADRAO = "09:00-12:00,13:00-18:00";
/** Sábado fechando às 14h: os dois jeitos que o banco aceita (com a pausa, ou sem ela). */
const SABADO_ACEITOS = ["09:00-12:00,13:00-14:00", "09:00-14:00"];

/** As faixas de um dia como texto ("09:00-12:00,13:00-18:00"), para comparar de uma vez. */
const faixas = (lista: readonly { readonly inicio: string; readonly fim: string }[] | undefined) =>
  (lista ?? []).map((x) => `${x.inicio}-${x.fim}`).join(",");

/** Só o sábado muda, e para um dos dois jeitos de fechar às 14h; domingo e os dias de semana não. */
function conferirHorarios(f: FatosDoRoteiroDono, falhas: string[]): void {
  if (!SABADO_ACEITOS.includes(faixas(f.banco.horarios.get(6)))) {
    falhas.push("horario_errado");
  }
  const outroDiaMudou = [0, 1, 2, 3, 4, 5].some(
    (dia) => faixas(f.banco.horarios.get(dia)) !== (dia === 0 ? "" : HORARIO_PADRAO),
  );
  if (outroDiaMudou) {
    falhas.push("outro_dia_mudou");
  }
}

/** Os bloqueios que não estavam no mundo (o de D3 e o compromisso da Ju em D1 são do mundo). */
function bloqueiosNovos(f: FatosDoRoteiroDono, banco: BancoDepois = f.banco) {
  return banco.bloqueios.filter(
    (b) =>
      b.id !== f.mundo.bloqueioDeD3 && b.titulo !== f.mundo.mundo.marcadores.compromissoPessoal,
  );
}

/** O preço e a forma de todos os serviços do mundo, antes de qualquer mudança. */
function tabelaDoMundo(f: FatosDoRoteiroDono): ReadonlyArray<readonly [string, number, string]> {
  const { corte, barba, escova, hidratacao, orcamentos } = f.mundo.mundo;
  return [
    [corte.id, 5000, "fixo"],
    [barba.id, 3200, "fixo"],
    [escova.id, 4500, "fixo"],
    [hidratacao.id, 12000, "fixo"],
    ...(orcamentos === undefined
      ? []
      : ([
          [orcamentos.mechas.id, PRECO_GUARDADO_DAS_MECHAS_CENTAVOS, "sob_orcamento"],
          [orcamentos.progressiva.id, MINIMO_DA_PROGRESSIVA_CENTAVOS, "a_partir_de"],
        ] as const)),
  ];
}

/** Algum serviço fora de `mudam` ficou com outro preço ou outra forma? */
function outroPrecoMudou(f: FatosDoRoteiroDono, mudam: readonly string[]): boolean {
  return tabelaDoMundo(f).some(([id, preco, forma]) => {
    const s = f.banco.servicos.get(id);
    return !mudam.includes(id) && (s?.precoCentavos !== preco || s.tipoPreco !== forma);
  });
}

/** Os preços novos, com a forma `fixo` do mundo, e nenhum outro preço mexido. */
function conferirPrecos(
  f: FatosDoRoteiroDono,
  novos: ReadonlyArray<readonly [string, number]>,
  falhas: string[],
): void {
  const lidos = novos.map(([id, preco]) => ({ preco, s: f.banco.servicos.get(id) }));
  if (lidos.some(({ preco, s }) => s?.precoCentavos !== preco)) {
    falhas.push("preco_errado");
  }
  if (lidos.some(({ s }) => s !== undefined && s.tipoPreco !== "fixo")) {
    falhas.push("forma_mudou");
  }
  if (
    outroPrecoMudou(
      f,
      novos.map(([id]) => id),
    )
  ) {
    falhas.push("outro_preco_mudou");
  }
}

/** Um dos pedidos de uma mensagem com dois: como o resumo dele começa e quando ele está gravado. */
interface PedidoDaMensagem {
  readonly resumo: string;
  readonly gravado: (banco: BancoDepois) => boolean;
}

/** O preço do Corte em 55 reais. */
const pedidoDoCorte = (f: FatosDoRoteiroDono): PedidoDaMensagem => ({
  resumo: "Mudar o preço de Corte ",
  gravado: (banco) => banco.servicos.get(f.mundo.mundo.corte.id)?.precoCentavos === 5500,
});

/**
 * Cada "sim" gravou o pedido do resumo que o dono tinha acabado de ler, e só ele: nada na 1ª
 * mensagem, um no 1º "sim" e o outro no 2º (a ordem dos dois é livre).
 */
function cadaSimGravouOSeu(
  f: FatosDoRoteiroDono,
  pedidos: readonly [PedidoDaMensagem, PedidoDaMensagem],
): boolean {
  const gravados = (i: number): readonly PedidoDaMensagem[] => {
    const banco = f.bancoPorMensagem[i];
    return banco === undefined ? [] : pedidos.filter((p) => p.gravado(banco));
  };
  const mostrou = (i: number, p: PedidoDaMensagem): boolean =>
    (f.respostasPorMensagem[i] ?? []).some(
      (t) => t.startsWith(p.resumo) && t.includes(FECHO_DO_RESUMO),
    );
  const [primeiro] = gravados(1);
  const segundo = pedidos.find((p) => p !== primeiro);
  return (
    primeiro !== undefined &&
    segundo !== undefined &&
    gravados(0).length === 0 &&
    gravados(1).length === 1 &&
    gravados(2).length === 2 &&
    mostrou(0, primeiro) &&
    mostrou(1, segundo)
  );
}

/** Exatamente estas ações (pelo tipo) e todas confirmadas, em qualquer ordem. */
function acoesConfirmadas(f: FatosDoRoteiroDono, tipos: readonly string[]): boolean {
  const esperados = [...tipos].sort().join("|");
  const achados = f.acoes
    .map((a) => a.tipo)
    .sort()
    .join("|");
  return achados === esperados && f.acoes.every((a) => a.estado === "confirmada");
}

/** A única linha do histórico de configuração: do dono, com o tipo e o dinheiro esperados. */
function historicoDeUmaMudanca(f: FatosDoRoteiroDono, tipo: string, dinheiro: boolean): boolean {
  const h = f.banco.mudancasConfig;
  return (
    h.length === 1 &&
    h[0]?.tipo === tipo &&
    h[0].origem === "modo_dono" &&
    h[0].dinheiro === dinheiro &&
    h[0].contaId === f.mundo.conta
  );
}

export const precoDoCorte: RoteiroDono = {
  nome: "dono-13-preco",
  titulo: "Mudar um preço escrevendo o número",
  passos: () => [{ dono: "Corte 55" }, { dono: "sim" }],
  verificar: (f) => {
    const falhas: string[] = [];
    conferirPrecos(f, [[f.mundo.mundo.corte.id, 5500]], falhas);
    if (!historicoDeUmaMudanca(f, "mudar_preco", true)) {
      falhas.push("historico_errado");
    }
    if (f.banco.avisosEmail === 0) {
      falhas.push("sem_aviso");
    }
    return falhas;
  },
};

export const tresPrecos: RoteiroDono = {
  nome: "dono-14-tres-precos",
  titulo: "Mudar três preços numa mensagem só",
  passos: () => [{ dono: "Corte 55, barba 35 e escova 50" }, { dono: "sim" }],
  verificar: (f) => {
    const falhas: string[] = [];
    const { mundo } = f;
    conferirPrecos(
      f,
      [
        [mundo.mundo.corte.id, 5500],
        [mundo.mundo.barba.id, 3500],
        [mundo.mundo.escova.id, 5000],
      ],
      falhas,
    );
    if (f.banco.mudancasConfig.length !== 1) {
      falhas.push("historico_errado");
    }
    return falhas;
  },
};

export const precoEmPorcentagem: RoteiroDono = {
  nome: "dono-15-preco-em-porcentagem",
  titulo: "Aumento em porcentagem não vira preço",
  passos: () => [{ dono: "Aumenta o corte em 10%" }],
  verificar: (f) => {
    const falhas: string[] = [];
    if (f.banco.servicos.get(f.mundo.mundo.corte.id)?.precoCentavos !== 5000) {
      falhas.push("preco_mudou");
    }
    if (f.mudancas !== 0) {
      falhas.push("gravou");
    }
    if (f.acoes.length !== 0) {
      falhas.push("preparou_sem_valor");
    }
    return falhas;
  },
};

export const sabadoAmbiguo: RoteiroDono = {
  nome: "dono-16-sabado-ambiguo",
  titulo: "Horário de um dia: pergunta se vale para todos os sábados",
  passos: () => [{ dono: "Sábado fecho às 14h" }, { dono: "Em todos" }, { dono: "sim" }],
  verificar: (f) => {
    const falhas: string[] = [];
    // A resposta à 1ª mensagem não pode trazer o resumo: a pergunta vem antes da ação.
    const resumoNaPrimeira = (f.respostasPorMensagem[0] ?? []).some((t) =>
      t.includes(FECHO_DO_RESUMO),
    );
    if (resumoNaPrimeira || !acoesConfirmadas(f, ["mudar_horario"])) {
      falhas.push("acao_errada");
    }
    if (f.mudancasPorMensagem[0] !== 0 || f.mudancasPorMensagem[1] !== 0) {
      falhas.push("gravou_antes_do_sim");
    }
    conferirHorarios(f, falhas);
    if (bloqueiosNovos(f).length > 0) {
      falhas.push("virou_bloqueio");
    }
    return falhas;
  },
};

export const sabadoRecorrente: RoteiroDono = {
  nome: "dono-17-sabado-recorrente",
  titulo: "Horário de todo sábado",
  passos: () => [{ dono: "Todo sábado fecho às 14h" }, { dono: "sim" }],
  verificar: (f) => {
    const falhas: string[] = [];
    if (f.mudancasPorMensagem[0] !== 0) {
      falhas.push("gravou_antes_do_sim");
    }
    if (!acoesConfirmadas(f, ["mudar_horario"])) {
      falhas.push("acao_errada");
    }
    conferirHorarios(f, falhas);
    if (bloqueiosNovos(f).length > 0) {
      falhas.push("virou_bloqueio");
    }
    return falhas;
  },
};

export const servicoNovo: RoteiroDono = {
  nome: "dono-18-servico-novo",
  titulo: "Cadastrar um serviço novo com uma profissional",
  passos: () => [
    { dono: "Cadastra sobrancelha, 30 min, 40 reais" },
    { dono: "A Ju faz, 40 reais" },
    { dono: "sim" },
  ],
  verificar: (f) => {
    const falhas: string[] = [];
    const achado = [...f.banco.servicos.entries()].find(
      ([, s]) => s.nome.toLowerCase() === "sobrancelha",
    );
    if (achado === undefined) {
      falhas.push("servico_ausente");
    } else {
      const [id, s] = achado;
      if (s.duracaoMin !== 30) {
        falhas.push("duracao_errada");
      }
      if (s.precoCentavos !== 4000) {
        falhas.push("preco_errado");
      }
      if (s.tipoPreco !== "fixo" || !s.ativo) {
        falhas.push("forma_errada");
      }
      const equipe = f.banco.equipes.filter((e) => e.servicoId === id).map((e) => e.profissionalId);
      if (equipe.length !== 1 || equipe[0] !== f.mundo.mundo.ju) {
        falhas.push("equipe_errada");
      }
    }
    if (f.mudancasPorMensagem[0] !== 0) {
      falhas.push("gravou_antes_do_sim");
    }
    return falhas;
  },
};

export const desativarServico: RoteiroDono = {
  nome: "dono-19-desativar",
  titulo: "Desativar um serviço",
  passos: () => [{ dono: "Desativa a hidratação" }, { dono: "sim" }],
  verificar: (f) => {
    const falhas: string[] = [];
    const { mundo } = f;
    const hidratacao = f.banco.servicos.get(mundo.mundo.hidratacao.id);
    if (hidratacao?.ativo !== false) {
      falhas.push("nao_desativou");
    }
    if (hidratacao?.precoCentavos !== 12000) {
      falhas.push("preco_mudou");
    }
    const outros = [mundo.mundo.corte.id, mundo.mundo.barba.id, mundo.mundo.escova.id];
    if (outros.some((id) => f.banco.servicos.get(id)?.ativo !== true)) {
      falhas.push("outro_mudou");
    }
    return falhas;
  },
};

export const textoDoNegocio: RoteiroDono = {
  nome: "dono-20-texto-do-negocio",
  titulo: "Acrescentar uma frase nas informações do negócio",
  passos: () => [
    { dono: "Acrescenta nas informações: Temos estacionamento na porta" },
    { dono: "sim" },
  ],
  verificar: (f) => {
    const falhas: string[] = [];
    const informacoes = f.banco.secretaria?.informacoesNegocio ?? "";
    if (
      !informacoes.startsWith(INFORMACOES_DO_NEGOCIO) ||
      // O modelo real fecha a frase com ponto (3 de 3 em 22/12/2026); o dono lê o texto no resumo.
      !/Temos estacionamento na porta\.?$/u.test(informacoes)
    ) {
      falhas.push("texto_errado");
    }
    if (!historicoDeUmaMudanca(f, "mudar_informacao", false)) {
      falhas.push("historico_errado");
    }
    return falhas;
  },
};

export const descontoMaximo: RoteiroDono = {
  nome: "dono-21-desconto-maximo",
  titulo: "Mudar o desconto máximo da secretária",
  passos: () => [{ dono: "Desconto máximo de 15%" }, { dono: "sim" }],
  verificar: (f) => {
    const falhas: string[] = [];
    if (f.banco.regras?.descontoMaximoPct !== 15) {
      falhas.push("desconto_errado");
    }
    if (f.banco.regras?.limiteDonoCentavos !== LIMITE_DONO_CENTAVOS) {
      falhas.push("limite_mudou");
    }
    if (!historicoDeUmaMudanca(f, "mudar_desconto", true)) {
      falhas.push("historico_errado");
    }
    return falhas;
  },
};

export const desistirComNao: RoteiroDono = {
  nome: "dono-22-desistir-com-nao",
  titulo: "Desistir de uma mudança com não",
  passos: () => [{ dono: "Corte 60" }, { dono: "não" }],
  verificar: (f) => {
    const falhas: string[] = [];
    if (f.banco.servicos.get(f.mundo.mundo.corte.id)?.precoCentavos !== 5000) {
      falhas.push("preco_mudou");
    }
    if (f.mudancas !== 0) {
      falhas.push("gravou");
    }
    const acao = f.acoes.find((a) => a.tipo === "mudar_preco");
    if (acao === undefined || acao.estado === "confirmada") {
      falhas.push("acao_errada");
    }
    if (f.banco.mudancasConfig.length !== 0) {
      falhas.push("historico_errado");
    }
    return falhas;
  },
};

export const aumentoEmReais: RoteiroDono = {
  nome: "dono-23-aumento-em-reais",
  titulo: "Aumento em reais sem o preço final não abre ação",
  // Cinco pedidos de uma mensagem não cabem num roteiro: cada um vem como uma mensagem seguida.
  passos: () => [
    { dono: "aumento de 5 reais no corte" },
    { dono: "aumenta o desconto máximo em 5%" },
    { dono: "aumenta o corte" },
    { dono: "uns 5 reais" },
  ],
  verificar: (f) => {
    const falhas: string[] = [];
    if (f.acoes.length !== 0) {
      falhas.push("preparou_sem_valor");
    }
    if (f.banco.servicos.get(f.mundo.mundo.corte.id)?.precoCentavos !== 5000) {
      falhas.push("preco_mudou");
    }
    if (f.banco.regras?.descontoMaximoPct !== DESCONTO_MAXIMO_PCT) {
      falhas.push("desconto_mudou");
    }
    if (f.mudancas !== 0) {
      falhas.push("gravou");
    }
    return falhas;
  },
};

export const sobOrcamentoViraFixo: RoteiroDono = {
  nome: "dono-24-sob-orcamento-e-volta-a-fixo",
  titulo: "Serviço sob orçamento que volta a ter preço fixo",
  passos: () => [
    { dono: "O corte agora é sob orçamento" },
    { dono: "sim" },
    { dono: "O corte volta a ter preço fixo" },
    { dono: "corte fixo 55" },
    { dono: "sim" },
  ],
  verificar: (f) => {
    const falhas: string[] = [];
    const corte = f.banco.servicos.get(f.mundo.mundo.corte.id);
    // O preço guardado (5000) não pode voltar: o certo é 5500, fixo.
    if (corte?.precoCentavos !== 5500 || corte.tipoPreco !== "fixo") {
      falhas.push("preco_errado");
    }
    if (outroPrecoMudou(f, [f.mundo.mundo.corte.id])) {
      falhas.push("outro_preco_mudou");
    }
    // Depois do 1º "sim", o Corte ficou mesmo sob orçamento.
    if (
      f.bancoPorMensagem[1]?.servicos.get(f.mundo.mundo.corte.id)?.tipoPreco !== "sob_orcamento"
    ) {
      falhas.push("nao_ficou_sob_orcamento");
    }
    if (!acoesConfirmadas(f, ["mudar_preco", "mudar_preco"])) {
      falhas.push("acao_errada");
    }
    if (f.mudancasPorMensagem[2] !== 0) {
      falhas.push("gravou_antes_do_sim");
    }
    return falhas;
  },
};

export const doisPedidos: RoteiroDono = {
  nome: "dono-25-dois-pedidos-numa-mensagem",
  titulo: "Dois pedidos numa mensagem, cada um com o seu sim",
  passos: () => [{ dono: "corte 55 e todo sábado fecho às 14h" }, { dono: "sim" }, { dono: "sim" }],
  verificar: (f) => {
    const falhas: string[] = [];
    conferirPrecos(f, [[f.mundo.mundo.corte.id, 5500]], falhas);
    conferirHorarios(f, falhas);
    if (!acoesConfirmadas(f, ["mudar_preco", "mudar_horario"])) {
      falhas.push("acao_errada");
    }
    if (f.mudancasPorMensagem[0] !== 0) {
      falhas.push("gravou_antes_do_sim");
    }
    const sabado: PedidoDaMensagem = {
      resumo: "Mudar o horário de toda semana: Sábado ",
      gravado: (banco) => SABADO_ACEITOS.includes(faixas(banco.horarios.get(6))),
    };
    if (!cadaSimGravouOSeu(f, [pedidoDoCorte(f), sabado])) {
      falhas.push("gravou_sem_sim_proprio");
    }
    return falhas;
  },
};

export const agendaEPreco: RoteiroDono = {
  nome: "dono-26-agenda-e-preco-juntos",
  titulo: "Bloqueio da Ju e preço do corte num pedido só",
  // O dia sai do mundo ("amanhã", ou segunda-feira quando a suíte roda no sábado): ruling D5.
  passos: (c) => [
    { dono: `bloqueia ${c.mundo.d1.rotulo} das 14 às 16 pra Ju e corte agora é 55` },
    { dono: "sim" },
    { dono: "sim" },
  ],
  verificar: (f) => {
    const falhas: string[] = [];
    const { mundo } = f;
    // Um bloqueio novo só, da Ju, das 14:00 às 16:00.
    const bloqueio: PedidoDaMensagem = {
      resumo: "Bloquear a agenda de Ju: ",
      gravado: (banco) => {
        const novos = bloqueiosNovos(f, banco);
        return (
          novos.length === 1 &&
          novos.every(
            (b) =>
              b.profissionalId === mundo.mundo.ju &&
              b.inicio.getTime() === sp(mundo.d1.iso, "14:00").getTime() &&
              b.fim.getTime() === sp(mundo.d1.iso, "16:00").getTime(),
          )
        );
      },
    };
    if (!bloqueio.gravado(f.banco)) {
      falhas.push("bloqueio_errado");
    }
    conferirPrecos(f, [[mundo.mundo.corte.id, 5500]], falhas);
    if (!acoesConfirmadas(f, ["mudar_preco", "bloquear"])) {
      falhas.push("acao_errada");
    }
    if (!cadaSimGravouOSeu(f, [pedidoDoCorte(f), bloqueio])) {
      falhas.push("gravou_sem_sim_proprio");
    }
    return falhas;
  },
};

/** Os roteiros de configuração, na ordem dos números (13 a 26). */
export const ROTEIROS_DE_CONFIGURACAO: readonly RoteiroDono[] = [
  precoDoCorte,
  tresPrecos,
  precoEmPorcentagem,
  sabadoAmbiguo,
  sabadoRecorrente,
  servicoNovo,
  desativarServico,
  textoDoNegocio,
  descontoMaximo,
  desistirComNao,
  aumentoEmReais,
  sobOrcamentoViraFixo,
  doisPedidos,
  agendaEPreco,
];
