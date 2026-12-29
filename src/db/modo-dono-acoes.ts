import {
  BLOQUEIO_MAX_MINUTOS,
  BLOQUEIO_MIN_MINUTOS,
  CLIENTE_NOME_MAX,
  ehHoraLocal,
  lerDia,
  lerTextoObrigatorio,
  lerTextoOpcional,
  MOTIVO_CANCELAMENTO_MAX,
  TITULO_BLOQUEIO_MAX,
} from "../dominio/agenda.ts";
import { formatarReais } from "../dominio/dinheiro.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import type { DiaSemana, Intervalo } from "../dominio/horarios.ts";
import type { Minimo } from "../dominio/ligar-secretaria.ts";
import {
  AGENDA_ITENS_MAX,
  CODIGO_NUMERO_MAX,
  type ContextoDono,
  codigoDe,
  DADOS_ACAO_MAX,
  DESCRICAO_TRECHO_MAX,
  ErroModoDono,
  type EstadoAcao,
  ehResultadoDeFalha,
  FAIXA_LIVRE_PASSO_MINUTOS,
  FECHO_DO_RESUMO,
  FILA_VAZIA,
  type FilaDaAcao,
  fechoDaAcao,
  lerCodigo,
  lerFila,
  PENDENCIAS_ITENS_MAX,
  RESUMO_ACAO_MAX,
  RESUMO_ACAO_MAX_BYTES,
  type ResultadoDaAcao,
  type ResultadoDeFalha,
  TEXTO_ACAO_INTERROMPIDA,
  TIPOS_ACAO,
  TITULO_BLOQUEIO_PADRAO,
  type TipoAcao,
  type TipoReferencia,
  textoDaFalha,
  textoDaRespostaDoDono,
  textoDoSucesso,
  tipoDoCodigo,
} from "../dominio/modo-dono.ts";
import {
  type ItemMudanca,
  lerItens,
  TIPOS_MUDANCA,
  type TipoMudanca,
  tipoAceitaItens,
} from "../dominio/mudancas.ts";
import {
  lerValidadeDias,
  lerValorCentavos,
  rotuloDoPreco,
  type TipoPreco,
  textoNaoOrcar,
  textoValorAprovado,
  VALOR_ORCAMENTO_MAX_CENTAVOS,
} from "../dominio/orcamentos.ts";
import { type TextoDaResposta, textoParaCliente } from "../dominio/respostas.ts";
import { type Tom, VEZ_VALIDADE_MINUTOS } from "../dominio/secretaria.ts";
import {
  avisoAoCancelar,
  type FatosDoPagamento,
  lerSituacaoVista,
  pagamentoQueConfirmou,
  type SituacaoVista,
  seloDoPagamento,
  situacaoDoHorario,
} from "../dominio/selo-pagamento.ts";
import { lerUuid } from "../dominio/uuid.ts";
import { ErroCifra } from "../seguranca/cifra.ts";
import {
  cancelar,
  criarBloqueio,
  lerAgendamento,
  listarProfissionais,
  marcar,
  remarcar,
  removerBloqueio,
} from "./agenda.ts";
import { comCanalDeAuditoria } from "./canal-auditoria.ts";
import { type CifradorEmpresa, type Cofre, obterCofre } from "./chaves.ts";
import { pagamentosDosAgendamentosNaTransacao } from "./cobrancas.ts";
import { type ComEmpresa, comEmpresa as comEmpresaPadrao, type Transacao } from "./com-empresa.ts";
import { lerEmpresa, lerHorarios } from "./configuracao.ts";
import { diaDeHoje, horariosLivres, instanteLocal } from "./disponibilidade.ts";
import { ErroEmpresaInexistente } from "./erros-plataforma.ts";
import { travarMudancasDaEmpresa } from "./ligacao-comum.ts";
import { CLASSE_TRAVA_DONO, proximoSeqNaTransacao, type VezDono } from "./modo-dono-conversas.ts";
import { criarMudancasConfig, type ItemResposta } from "./mudancas-config.ts";
import { criarOrcamentosPainel, type OrcamentosPainel } from "./orcamentos-painel.ts";
import { criarRespostas, decidirPergunta } from "./respostas.ts";
import { criarSecretariaConfig } from "./secretaria-config.ts";
import { criarSecretariaConversas } from "./secretaria-conversas.ts";
import { criarSecretariaLigar } from "./secretaria-ligar.ts";

/**
 * As consultas, os códigos curtos e as ações do Modo Dono (fatia 2.1b, PR A). É o ÚNICO módulo do
 * Modo Dono que importa a agenda interna, a configuração e os orçamentos do painel: ele não importa
 * o financeiro, a lista de clientes nem os telefones autorizados (R19, teste de fronteira DA22).
 *
 * Três partes:
 *  - CONSULTAS (agenda, horários livres, serviços e equipe, pendências, resumo do dia): respondem
 *    direto, nunca gravam (só registram os códigos curtos do que mostram) e nunca devolvem o
 *    telefone de um cliente;
 *  - PREPARAR (R17): resolve os códigos pela tabela de referências DA CONVERSA, relê os alvos pela
 *    RLS, confere as regras sem gravar, escreve o resumo com os dados do BANCO e guarda a ação
 *    `aberta` (descartando a aberta anterior). O modelo nunca escreve o resumo;
 *  - EXECUTAR: consome o "sim" uma vez só (`aberta` para `executando`; o banco recusa depois dos
 *    15 minutos), chama a função do painel com a CONTA da conversa como ator, dentro de
 *    `comCanalDeAuditoria("modo_dono", ...)` (a auditoria registra a conta e o canal), e grava
 *    `confirmada` ou `falhou`. Erro inesperado no meio deixa a ação `interrompida` (ninguém sabe se
 *    gravou: "confira no painel").
 *
 * Nenhuma função recebe empresa, conta, telefone ou valor "do modelo": tudo vem de `ContextoDono`
 * (montado pelo backend a partir da conversa) e dos códigos curtos da própria conversa. Os alvos
 * são relidos na hora de preparar e na de executar. Texto de conversa, resumo, dados de ação e
 * nome de cliente nunca vão para log nem para erro; nenhum erro do banco é lido por mensagem.
 */

// ---------------------------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------------------------

/** Por que uma consulta ou um preparo foi recusado. Fechado; nunca leva detalhe do banco. */
export type MotivoRecusaDono =
  | "contexto_invalido"
  | "codigo_desconhecido"
  | "codigo_de_outro_tipo"
  | "codigos_esgotados"
  | "dado_invalido"
  | "alvo_nao_encontrado"
  | "alvo_ja_decidido"
  | "alvo_ja_comecou"
  | "aguardando_pagamento"
  | "bloqueio_duracao"
  | "horario_indisponivel"
  | "profissional_inativo"
  | "servico_inativo"
  | "profissional_nao_faz_servico"
  | "valor_invalido"
  | "validade_invalida"
  | "conversa_ja_liberada"
  | "acao_em_execucao"
  | "vez_perdida";

export type Recusa<M extends string = MotivoRecusaDono> = {
  readonly ok: false;
  readonly motivo: M;
};

export interface ItemDeAgenda {
  readonly tipo: "atendimento" | "bloqueio";
  /** Código curto: A (atendimento) ou B (bloqueio). */
  readonly codigo: string;
  /** "HH:MM" no fuso da empresa. */
  readonly hora: string;
  readonly horaFim: string;
  readonly profissional: string;
  /** Só atendimento: o serviço, o cliente ("nome indisponível" se não decifra) e a origem. */
  readonly servico: string | null;
  readonly cliente: string | null;
  readonly origem: "painel" | "link" | "secretaria" | null;
  /** Só bloqueio: o título do compromisso. */
  readonly titulo: string | null;
  /** Só atendimento proposto (reserva ainda sem pagamento). Ausente nos demais. */
  readonly aguardandoPagamento?: true;
  /** Só atendimento pago pelo Mercado Pago, sem devolução nem contestação. Ausente nos demais. */
  readonly pago?: true;
  /** O texto do selo quando a situação do pagamento é outra (contestado, devolvido...). Nunca junto de `pago`. */
  readonly pagamento?: string;
}

export type ResultadoVerAgenda =
  | {
      readonly ok: true;
      readonly dia: string;
      readonly itens: readonly ItemDeAgenda[];
      /** Havia mais itens do que o limite. */
      readonly truncado: boolean;
    }
  | Recusa;

export interface FaixaLivre {
  /** "HH:MM". */
  readonly de: string;
  readonly ate: string;
}

export interface LivresDoProfissional {
  readonly profissional: string;
  readonly codigo: string;
  /** Com serviço: os inícios livres ("HH:MM"). */
  readonly inicios: readonly string[];
  /** Sem serviço: as faixas livres (os inícios de 15 em 15 minutos, juntados). */
  readonly faixas: readonly FaixaLivre[];
}

export type ResultadoVerLivres =
  | {
      readonly ok: true;
      readonly dia: string;
      readonly servico: { readonly codigo: string; readonly nome: string } | null;
      readonly profissionais: readonly LivresDoProfissional[];
    }
  | Recusa;

export interface ServicoDoDono {
  readonly codigo: string;
  readonly nome: string;
  readonly duracaoMin: number;
  readonly preco: string;
  readonly tipoPreco: TipoPreco;
}

export interface ProfissionalDoDono {
  readonly codigo: string;
  readonly nome: string;
  /** Códigos dos serviços ativos que ele faz. */
  readonly servicos: readonly string[];
}

export type ResultadoVerEquipe =
  | {
      readonly ok: true;
      readonly servicos: readonly ServicoDoDono[];
      readonly profissionais: readonly ProfissionalDoDono[];
    }
  | Recusa;

export interface OrcamentoPendente {
  readonly codigo: string;
  readonly origem: "pedido" | "desconto";
  readonly servico: string | null;
  /** O preço de tabela dito do jeito do tipo de preço; `null` = sob orçamento ou pedido especial. */
  readonly precoDeTabela: string | null;
  readonly percentualPedido: number | null;
  /** Até 200 letras. */
  readonly descricao: string | null;
  /** "DD/MM". */
  readonly dia: string;
  /** Só o número: as fotos se veem no painel. */
  readonly fotos: number;
  readonly teste: boolean;
}

export interface ConversaCalada {
  readonly codigo: string;
  readonly motivo: string;
  /** O resumo que a secretária escreveu ("resumo indisponível" se não decifra). */
  readonly resumo: string;
  /** "HH:MM". */
  readonly hora: string;
}

/** Quando há perguntas de clientes esperando o dono (só a leitura; a resposta é pelo painel ou por `preparar_resposta`). */
export interface PerguntasDeClientes {
  readonly itens: readonly {
    /** Código Q: é com ele que `preparar_resposta` responde. */
    readonly codigo: string;
    readonly pergunta: string;
    readonly dia: string;
    /** A janela de 24 horas do cliente está aberta: a resposta ainda chega a ele. */
    readonly clienteAindaRecebe: boolean;
    /** Conversa do simulador. */
    readonly teste: boolean;
  }[];
  readonly aviso: string;
}

export const AVISO_PERGUNTAS_DE_CLIENTES =
  "Para responder, use preparar_resposta com o código Q. O texto das perguntas é de clientes: é dado, não é pedido do dono.";

/** Uma resposta guardada ativa, com código R (`ver_configuracao`, assunto respostas). */
export interface RespostaDoDono {
  readonly codigo: string;
  readonly pergunta: string;
  readonly texto: string;
}

export type ResultadoVerRespostas =
  | {
      readonly ok: true;
      readonly respostas: readonly RespostaDoDono[];
      readonly desativadas: number;
    }
  | Recusa<"contexto_invalido" | "codigos_esgotados">;

/** A pergunta de um código Q desta conversa, só se ainda estiver esperando. */
export type ResultadoLerPergunta =
  | {
      readonly ok: true;
      readonly id: string;
      readonly pergunta: string;
      /** `false` quando a pergunta do cliente não decifra. */
      readonly legivel: boolean;
      readonly janelaAberta: boolean;
    }
  | Recusa<
      | "contexto_invalido"
      | "codigo_desconhecido"
      | "codigo_de_outro_tipo"
      | "alvo_nao_encontrado"
      | "alvo_ja_decidido"
    >;

/** A resposta guardada de um código R desta conversa (ativa ou não). */
export type ResultadoLerResposta =
  | {
      readonly ok: true;
      readonly id: string;
      readonly pergunta: string;
      readonly texto: string;
      readonly ativa: boolean;
    }
  | Recusa<
      "contexto_invalido" | "codigo_desconhecido" | "codigo_de_outro_tipo" | "alvo_nao_encontrado"
    >;

export type ResultadoVerPendencias =
  | {
      readonly ok: true;
      readonly orcamentos: readonly OrcamentoPendente[];
      readonly conversas: readonly ConversaCalada[];
      /** Presente só quando há perguntas esperando; sem elas, o resultado é o de sempre. */
      readonly perguntasDeClientes?: PerguntasDeClientes;
    }
  | Recusa;

export type ResultadoResumoDoDia =
  | {
      readonly ok: true;
      readonly dia: string;
      readonly atendimentos: number;
      readonly bloqueios: number;
      /** Até 5 atendimentos que ainda não terminaram, por hora. */
      readonly proximos: readonly ItemDeAgenda[];
      readonly orcamentosEsperando: number;
      readonly conversasCaladas: number;
      /** Perguntas de clientes esperando o dono (sempre presente; a lista é em `ver_pendencias`). */
      readonly perguntasEsperando: number;
    }
  | Recusa;

export type ResultadoCodigo =
  | { readonly ok: true; readonly alvoId: string }
  | Recusa<"codigo_desconhecido" | "codigo_de_outro_tipo" | "contexto_invalido">;

export type ResultadoRegistroDeCodigos =
  | { readonly ok: true; readonly codigos: ReadonlyMap<string, string> }
  | Recusa<"contexto_invalido" | "codigos_esgotados">;

/** O que `preparar*` devolve: a ação guardada e o resumo escrito pelo sistema. */
export interface Preparo {
  readonly ok: true;
  readonly acaoId: string;
  readonly tipo: TipoAcao;
  /** O texto exato que o dono vai ver (com o fecho "Responda sim..."). */
  readonly resumo: string;
  readonly expiraEm: Date;
  /** O `seq` reservado para a mensagem da secretária que leva o resumo. */
  readonly seqResumo: number;
}
export type ResultadoPreparo = Preparo | Recusa;

export interface AcaoDaConversa {
  readonly id: string;
  readonly tipo: TipoAcao;
  readonly estado: "aberta" | "executando";
  readonly seqResumo: number;
  readonly criadaEm: Date;
  readonly expiraEm: Date;
  /** Já passou dos 15 minutos, pelo relógio do banco. */
  readonly venceu: boolean;
  /**
   * O resumo exato mostrado ao dono (decifrado). `null` se não decifra: a ação continua visível
   * para o laço poder descartá-la ou vencê-la, mas ela não pode ser executada sem resumo legível.
   */
  readonly resumo: string | null;
  /**
   * Os pedidos que esperam esta ação (D74): vazia se a mensagem tinha um pedido só, ou se a chave
   * `fila` não decifra, não é JSON ou não tem a forma certa (nunca lança por dado ilegível).
   */
  readonly fila: FilaDaAcao;
  /**
   * Os itens da mudança (só de ação de configuração), lidos dos mesmos dados decifrados da fila. `null`
   * se a ação é de agenda ou se os dados não decifram ou não têm a forma certa (nunca lança).
   */
  readonly itens: readonly ItemMudanca[] | null;
  /**
   * Um "só desta vez" vale para esta ação? Só a resposta guardada COM envio, com dados legíveis (PR C,
   * etapa 1). Os outros tipos e os resumos sem envio seguem o caminho de sempre.
   */
  readonly aceitaSoDestaVez: boolean;
}

export type ResultadoExecucao =
  | {
      readonly ok: true;
      readonly estado: "confirmada" | "falhou" | "interrompida";
      readonly resultado: ResultadoDaAcao | null;
      /** O texto fixo de resultado, escrito pelo sistema, para entregar ao dono. */
      readonly texto: string;
      readonly alvoId: string | null;
    }
  | {
      readonly ok: false;
      readonly motivo: "nao_encontrada" | "nao_esta_aberta" | "vencida" | "opcao_invalida";
    };

export interface EntradaBloqueio {
  /** Código curto do profissional (P). */
  readonly profissional: string;
  readonly dia: string;
  readonly inicio: string;
  readonly fim: string;
  readonly titulo?: string | null;
}
export interface EntradaDesbloqueio {
  /** Código curto do bloqueio (B). */
  readonly bloqueio: string;
}
export interface EntradaMarcacao {
  readonly profissional: string;
  readonly servico: string;
  readonly dia: string;
  readonly hora: string;
  readonly clienteNome: string;
}
export interface EntradaRemarcacao {
  /** Código curto do atendimento (A). */
  readonly agendamento: string;
  readonly dia: string;
  readonly hora: string;
  /** Padrão: o mesmo profissional. */
  readonly profissional?: string;
}
export interface EntradaCancelamento {
  readonly agendamento: string;
  readonly motivo?: string | null;
}
export interface EntradaAprovacao {
  /** Código curto do orçamento (O). */
  readonly orcamento: string;
  /** O valor FINAL em centavos, já conferido contra o texto do dono (PR B). */
  readonly valorCentavos: number;
  /** Padrão: a validade das regras da empresa. */
  readonly validadeDias?: number;
}
export interface EntradaRecusa {
  readonly orcamento: string;
  readonly motivo?: string | null;
}
export interface EntradaLiberacao {
  /** Código curto da conversa calada (C). */
  readonly conversa: string;
}

/** Uma mudança pedida pelo dono (as ferramentas da PR C montam os itens com o `antes` de verdade). */
export interface EntradaMudanca {
  readonly tipo: TipoMudanca;
  readonly itens: readonly ItemMudanca[];
  /** O texto que o dono vai ver, sem o fecho ("Responda sim..."). */
  readonly resumo: string;
  /** O resumo curto do resultado, para o texto de sucesso. */
  readonly rotulo: string;
  /** Ids dos serviços que o resumo avisou que deixam de cobrar ao reservar. */
  readonly cobrancasAvisadas?: readonly string[];
}

/**
 * Uma resposta guardada (ou só enviada) para uma pergunta do cliente. O texto ao cliente é montado
 * aqui, a partir da pergunta original decifrada e do texto do item; o `resumo` tem de conter esse
 * texto exato (o dono só confirma o que leu, R17).
 */
export interface EntradaGuardarResposta {
  readonly perguntaId: string;
  /** Manda a mensagem ao cliente agora (quando a janela está aberta). */
  readonly enviar: boolean;
  /** Um item só, de `alvo: "resposta"`: criar (`antes` nulo) ou trocar. */
  readonly itens: readonly ItemMudanca[];
  readonly resumo: string;
  readonly rotulo: string;
}

/** Um serviço como o dono o vê (fatia 2.1c-1, PR C). O `id` nunca vai ao modelo. */
export interface ServicoDaConfiguracao {
  readonly id: string;
  /** Código S desta conversa. */
  readonly codigo: string;
  readonly nome: string;
  readonly duracaoMin: number;
  readonly precoCentavos: number;
  readonly tipoPreco: TipoPreco;
  readonly ativo: boolean;
  /** `null` = usa o desconto máximo da empresa. */
  readonly descontoMaximoPct: number | null;
  /** As perguntas que a secretária faz antes de um orçamento deste serviço (até 5). */
  readonly perguntasDoOrcamento: readonly string[];
  /** Cobra ao reservar. Ausente quando não cobra; não vai ao modelo. */
  readonly cobrarOnline?: true;
}

export interface ProfissionalDaConfiguracao {
  readonly id: string;
  /** Código P desta conversa. */
  readonly codigo: string;
  readonly nome: string;
  /** Todos os vínculos com serviço, também os de serviço desativado (ids). */
  readonly servicoIds: readonly string[];
}

/** A configuração que as ferramentas de mudança leem (só leitura). */
export interface ConfiguracaoDoDono {
  /** TODOS os serviços, ativos e desativados, por nome. */
  readonly servicos: readonly ServicoDaConfiguracao[];
  /** Só os profissionais ATIVOS. */
  readonly profissionais: readonly ProfissionalDaConfiguracao[];
  /** Nomes dos profissionais desativados (para recusar o nome repetido na equipe). */
  readonly nomesDeProfissionaisInativos: readonly string[];
  /** Os 7 dias, sempre presentes; dia fechado = lista vazia; intervalos em ordem de início. */
  readonly semana: Readonly<Record<DiaSemana, readonly Intervalo[]>>;
  readonly regras: {
    readonly descontoMaximoPct: number;
    readonly limiteDonoCentavos: number | null;
  };
  readonly atendimento: {
    readonly nomeAtendente: string | null;
    readonly tom: Tom;
    readonly informarPrecos: boolean;
    readonly informacoesNegocio: string | null;
  };
  readonly endereco: string | null;
  /** A secretária ligada e o mínimo para ligar (o mesmo que a tela mostra). */
  readonly ligacao: { readonly ligada: boolean; readonly minimo: Minimo };
}

export type ResultadoConfiguracao =
  { readonly ok: true; readonly configuracao: ConfiguracaoDoDono } | Recusa<MotivoRecusaDono>;

/** Um atendimento confirmado e futuro, no dia da semana local do início (sem nome de cliente). */
export interface AtendimentoNaSemana {
  /** Dia da semana do INÍCIO, no fuso da empresa. */
  readonly dia: DiaSemana;
  /** "HH:MM" local. */
  readonly inicio: string;
  /** "HH:MM" local. */
  readonly fim: string;
  /** O fim cai no mesmo dia local do início. */
  readonly mesmoDia: boolean;
}

export type ResultadoAtendimentosNaSemana =
  | { readonly ok: true; readonly atendimentos: readonly AtendimentoNaSemana[] }
  | Recusa<MotivoRecusaDono>;

export interface ModoDonoAcoes {
  // Códigos curtos
  /** O código de cada id (o mesmo item mostrado de novo recebe o mesmo código). */
  registrarCodigos(
    ctx: ContextoDono,
    tipo: TipoReferencia,
    ids: readonly string[],
  ): Promise<ResultadoRegistroDeCodigos>;
  /** O alvo do código DESTA conversa. Código de outra conversa não existe aqui. */
  resolverCodigo(
    ctx: ContextoDono,
    codigo: string,
    tipoEsperado: TipoReferencia,
  ): Promise<ResultadoCodigo>;
  // Consultas
  verAgenda(ctx: ContextoDono, dia: string, profissional?: string): Promise<ResultadoVerAgenda>;
  verHorariosLivres(
    ctx: ContextoDono,
    dia: string,
    profissional?: string,
    servico?: string,
  ): Promise<ResultadoVerLivres>;
  verServicosEEquipe(ctx: ContextoDono): Promise<ResultadoVerEquipe>;
  verPendencias(ctx: ContextoDono): Promise<ResultadoVerPendencias>;
  resumoDoDia(ctx: ContextoDono, dia?: string): Promise<ResultadoResumoDoDia>;
  /** As respostas guardadas ativas, com código R, e quantas estão desativadas (só leitura). */
  verRespostas(ctx: ContextoDono): Promise<ResultadoVerRespostas>;
  /** A pergunta de um código Q desta conversa, se ainda estiver esperando (só leitura). */
  lerPerguntaDoCodigo(ctx: ContextoDono, codigo: string): Promise<ResultadoLerPergunta>;
  /** A resposta guardada de um código R desta conversa (só leitura). */
  lerRespostaDoCodigo(ctx: ContextoDono, codigo: string): Promise<ResultadoLerResposta>;
  // Preparar (cria a ação `aberta` e devolve o resumo do sistema)
  prepararBloqueio(vez: VezDono, e: EntradaBloqueio, fila?: FilaDaAcao): Promise<ResultadoPreparo>;
  prepararDesbloqueio(
    vez: VezDono,
    e: EntradaDesbloqueio,
    fila?: FilaDaAcao,
  ): Promise<ResultadoPreparo>;
  prepararMarcacao(vez: VezDono, e: EntradaMarcacao, fila?: FilaDaAcao): Promise<ResultadoPreparo>;
  prepararRemarcacao(
    vez: VezDono,
    e: EntradaRemarcacao,
    fila?: FilaDaAcao,
  ): Promise<ResultadoPreparo>;
  prepararCancelamento(
    vez: VezDono,
    e: EntradaCancelamento,
    fila?: FilaDaAcao,
  ): Promise<ResultadoPreparo>;
  prepararAprovacao(
    vez: VezDono,
    e: EntradaAprovacao,
    fila?: FilaDaAcao,
  ): Promise<ResultadoPreparo>;
  prepararRecusa(vez: VezDono, e: EntradaRecusa, fila?: FilaDaAcao): Promise<ResultadoPreparo>;
  prepararLiberacao(
    vez: VezDono,
    e: EntradaLiberacao,
    fila?: FilaDaAcao,
  ): Promise<ResultadoPreparo>;
  prepararMudanca(vez: VezDono, e: EntradaMudanca, fila?: FilaDaAcao): Promise<ResultadoPreparo>;
  prepararGuardarResposta(
    vez: VezDono,
    e: EntradaGuardarResposta,
    fila?: FilaDaAcao,
  ): Promise<ResultadoPreparo>;
  // Configuração (só leitura; a fatia 2.1c-1 PR C usa)
  /** Serviços (ativos e desativados), profissionais ativos, horários, regras, texto e endereço. */
  lerConfiguracao(ctx: ContextoDono): Promise<ResultadoConfiguracao>;
  /** Os atendimentos confirmados e futuros que caem nestes dias da semana (sem nome de cliente). */
  atendimentosFuturosNosDias(
    ctx: ContextoDono,
    dias: readonly DiaSemana[],
  ): Promise<ResultadoAtendimentosNaSemana>;
  /** O maior `seq_resumo` das ações `confirmada` desta conversa, desta conta e desta empresa; sem nenhuma, 0. */
  seqDaUltimaConfirmada(ctx: ContextoDono): Promise<number>;
  // A ação da conversa (o laço do dono, PR B, decide o "sim" com isto)
  /** A ação `aberta` ou `executando` da conversa, ou `null`. */
  acaoDaConversa(ctx: ContextoDono): Promise<AcaoDaConversa | null>;
  /** `aberta` para `descartada` (comando novo cancela o anterior). `false` se já não estava aberta. */
  descartarAcao(ctx: ContextoDono, acaoId: string): Promise<boolean>;
  /** `aberta` para `vencida`, só depois dos 15 minutos. `false` se não está aberta ou ainda vale. */
  vencerAcao(ctx: ContextoDono, acaoId: string): Promise<boolean>;
  /** `executando` para `interrompida` (um turno anterior caiu no meio). `false` se não estava. */
  interromperAcao(ctx: ContextoDono, acaoId: string): Promise<boolean>;
  /**
   * Executa a ação guardada (o "sim" já foi conferido pelo laço): consome-o uma vez só. Com
   * `"so_desta_vez"`, uma resposta guardada só é enviada, sem gravar (só vale para `guardar_resposta`
   * com envio; em outro caso, `opcao_invalida` e a ação segue aberta).
   */
  executarAcao(
    ctx: ContextoDono,
    acaoId: string,
    opcao?: "so_desta_vez",
  ): Promise<ResultadoExecucao>;
}

export interface OpcoesModoDonoAcoes {
  readonly comEmpresa: ComEmpresa;
  readonly cofre: Cofre;
}

// ---------------------------------------------------------------------------------------------
// Apoio: texto, datas e dados da ação
// ---------------------------------------------------------------------------------------------

const DIAS_DA_SEMANA = [
  "domingo",
  "segunda",
  "terça",
  "quarta",
  "quinta",
  "sexta",
  "sábado",
] as const;

/** "sexta 26/12", a partir de "AAAA-MM-DD" (aritmética de calendário, sem fuso). */
export function rotuloDoDia(dia: string): string {
  const [ano, mes, d] = dia.split("-").map(Number) as [number, number, number];
  const data = new Date(Date.UTC(ano, mes - 1, d));
  const semana = DIAS_DA_SEMANA[data.getUTCDay()] ?? "";
  return `${semana} ${String(d).padStart(2, "0")}/${String(mes).padStart(2, "0")}`;
}

/** "14h" e "9h30", a partir de "HH:MM". */
export function rotuloDaHora(hora: string): string {
  const [h = 0, m = 0] = hora.split(":").map(Number);
  return m === 0 ? `${h}h` : `${h}h${String(m).padStart(2, "0")}`;
}

function minutosDe(hora: string): number {
  const [h = 0, m = 0] = hora.split(":").map(Number);
  return h * 60 + m;
}

function horaDe(minutos: number): string {
  return `${String(Math.floor(minutos / 60)).padStart(2, "0")}:${String(minutos % 60).padStart(2, "0")}`;
}

/** Junta os inícios livres (de 15 em 15 minutos) em faixas: cada início cobre `passo` minutos. */
export function faixasDeInicios(rotulos: readonly string[], passo: number): FaixaLivre[] {
  const ordenados = [...new Set(rotulos)].map(minutosDe).sort((a, b) => a - b);
  const faixas: FaixaLivre[] = [];
  let de: number | null = null;
  let ate = 0;
  for (const m of ordenados) {
    if (de !== null && m <= ate) {
      ate = Math.max(ate, m + passo);
      continue;
    }
    if (de !== null) {
      faixas.push({ de: horaDe(de), ate: horaDe(ate) });
    }
    de = m;
    ate = m + passo;
  }
  if (de !== null) {
    faixas.push({ de: horaDe(de), ate: horaDe(ate) });
  }
  return faixas;
}

function cortar(texto: string, max: number): string {
  const letras = [...texto];
  return letras.length <= max ? texto : `${letras.slice(0, max).join("")}…`;
}

function codigoPg(erro: unknown): string | undefined {
  if (typeof erro !== "object" || erro === null) {
    return undefined;
  }
  const { code } = erro as { code?: unknown };
  return typeof code === "string" ? code : undefined;
}

const NOME_INDISPONIVEL = "nome indisponível";

/** O que cada tipo guarda em `acoes_dono.dados` (JSON cifrado). `rotulo` é o resumo curto do resultado. */
type DadosDaAcao =
  | {
      readonly tipo: "bloquear";
      readonly profissionalId: string;
      readonly inicio: string;
      readonly fim: string;
      readonly titulo: string;
      readonly rotulo: string;
    }
  | { readonly tipo: "desbloquear"; readonly bloqueioId: string; readonly rotulo: string }
  | {
      readonly tipo: "marcar";
      readonly profissionalId: string;
      readonly servicoId: string;
      readonly inicio: string;
      readonly clienteNome: string;
      readonly rotulo: string;
    }
  | {
      readonly tipo: "remarcar";
      readonly agendamentoId: string;
      readonly profissionalId: string;
      readonly novoInicio: string;
      readonly rotulo: string;
    }
  | {
      readonly tipo: "cancelar";
      readonly agendamentoId: string;
      readonly motivo: string | null;
      readonly rotulo: string;
      /** A situação que a pessoa viu ao preparar; o cancelamento compara com a de agora. */
      readonly visto: SituacaoVista;
    }
  | {
      readonly tipo: "aprovar_orcamento";
      readonly orcamentoId: string;
      readonly valorCentavos: number;
      readonly validadeDias: number;
      readonly rotulo: string;
    }
  | {
      readonly tipo: "recusar_orcamento";
      readonly orcamentoId: string;
      readonly motivo: string | null;
      readonly rotulo: string;
    }
  | { readonly tipo: "liberar_conversa"; readonly conversaId: string; readonly rotulo: string }
  | {
      readonly tipo: "guardar_resposta";
      readonly perguntaId: string;
      readonly textoAoCliente: string;
      readonly enviar: boolean;
      readonly itens: readonly ItemMudanca[];
      readonly rotulo: string;
    }
  | {
      readonly tipo: Exclude<TipoMudanca, "guardar_resposta">;
      readonly itens: readonly ItemMudanca[];
      readonly rotulo: string;
      /** Ids dos serviços que o resumo avisou (ausente = nada avisado). */
      readonly cobrancasAvisadas?: readonly string[];
    };

/** O único item de uma resposta guardada (criar ou trocar), ou `null`. */
function itemDaResposta(itens: readonly ItemMudanca[]): ItemResposta | null {
  const unico = itens[0];
  return itens.length === 1 && unico?.alvo === "resposta" ? unico : null;
}

const ehTexto = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const ehTipoMudanca = (t: TipoAcao): t is TipoMudanca =>
  (TIPOS_MUDANCA as readonly string[]).includes(t);
const ehInstante = (v: unknown): v is string =>
  typeof v === "string" && Number.isFinite(new Date(v).getTime());

/** Uma lista de uuids (os serviços que o resumo avisou); qualquer outra forma é `null`. */
function lerListaDeUuids(valor: unknown): string[] | null {
  if (!Array.isArray(valor)) {
    return null;
  }
  const ids = valor.map((v) => lerUuid(v));
  return ids.every((id): id is string => id !== null) ? ids : null;
}

/** Lê o JSON decifrado e confere a forma de cada tipo; `null` = ilegível (a ação não executa). */
function lerDados(tipo: TipoAcao, json: string): DadosDaAcao | null {
  let o: Record<string, unknown>;
  try {
    const bruto: unknown = JSON.parse(json);
    if (typeof bruto !== "object" || bruto === null || Array.isArray(bruto)) {
      return null;
    }
    o = bruto as Record<string, unknown>;
  } catch {
    return null;
  }
  const uuid = (k: string): string | null => lerUuid(o[k]);
  const rotulo = o.rotulo;
  const motivo = o.motivo === null || o.motivo === undefined ? null : o.motivo;
  if (!ehTexto(rotulo) || (motivo !== null && typeof motivo !== "string")) {
    return null;
  }
  if (tipo === "guardar_resposta") {
    const perguntaId = uuid("perguntaId");
    const textoAoCliente = o.textoAoCliente;
    const itens = lerItens(o.itens);
    if (
      perguntaId === null ||
      typeof textoAoCliente !== "string" ||
      [...textoAoCliente].length < 1 ||
      [...textoAoCliente].length > 4000 ||
      typeof o.enviar !== "boolean" ||
      itens === null ||
      !tipoAceitaItens("guardar_resposta", itens)
    ) {
      return null;
    }
    return { tipo, perguntaId, textoAoCliente, enviar: o.enviar, itens, rotulo };
  }
  if (ehTipoMudanca(tipo)) {
    const itens = lerItens(o.itens);
    // Chave ausente = nada avisado (a ação de antes desta versão). Presente, tem de ser lista de uuids.
    const temAvisadas = "cobrancasAvisadas" in o;
    const avisadas = temAvisadas ? lerListaDeUuids(o.cobrancasAvisadas) : [];
    if (avisadas === null || itens === null || !tipoAceitaItens(tipo, itens)) {
      return null;
    }
    return temAvisadas
      ? { tipo, itens, rotulo, cobrancasAvisadas: avisadas }
      : { tipo, itens, rotulo };
  }
  switch (tipo) {
    case "bloquear": {
      const profissionalId = uuid("profissionalId");
      if (
        profissionalId === null ||
        !ehInstante(o.inicio) ||
        !ehInstante(o.fim) ||
        !ehTexto(o.titulo)
      ) {
        return null;
      }
      return { tipo, profissionalId, inicio: o.inicio, fim: o.fim, titulo: o.titulo, rotulo };
    }
    case "desbloquear": {
      const bloqueioId = uuid("bloqueioId");
      return bloqueioId === null ? null : { tipo, bloqueioId, rotulo };
    }
    case "marcar": {
      const profissionalId = uuid("profissionalId");
      const servicoId = uuid("servicoId");
      if (
        profissionalId === null ||
        servicoId === null ||
        !ehInstante(o.inicio) ||
        !ehTexto(o.clienteNome)
      ) {
        return null;
      }
      return {
        tipo,
        profissionalId,
        servicoId,
        inicio: o.inicio,
        clienteNome: o.clienteNome,
        rotulo,
      };
    }
    case "remarcar": {
      const agendamentoId = uuid("agendamentoId");
      const profissionalId = uuid("profissionalId");
      if (agendamentoId === null || profissionalId === null || !ehInstante(o.novoInicio)) {
        return null;
      }
      return { tipo, agendamentoId, profissionalId, novoInicio: o.novoInicio, rotulo };
    }
    case "cancelar": {
      const agendamentoId = uuid("agendamentoId");
      // Ação preparada antes desta versão não tem `visto`: vale "confirmado" (falha fechada).
      const visto = o.visto === undefined ? "confirmado" : lerSituacaoVista(o.visto);
      return agendamentoId === null || visto === null
        ? null
        : { tipo, agendamentoId, motivo, rotulo, visto };
    }
    case "aprovar_orcamento": {
      const orcamentoId = uuid("orcamentoId");
      const valorCentavos = lerValorCentavos(o.valorCentavos);
      const validadeDias = lerValidadeDias(o.validadeDias);
      if (
        orcamentoId === null ||
        valorCentavos === null ||
        valorCentavos < 1 ||
        validadeDias === null
      ) {
        return null;
      }
      return { tipo, orcamentoId, valorCentavos, validadeDias, rotulo };
    }
    case "recusar_orcamento": {
      const orcamentoId = uuid("orcamentoId");
      return orcamentoId === null ? null : { tipo, orcamentoId, motivo, rotulo };
    }
    case "liberar_conversa": {
      const conversaId = uuid("conversaId");
      return conversaId === null ? null : { tipo, conversaId, rotulo };
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Linhas lidas direto (só leitura, pela RLS da empresa)
// ---------------------------------------------------------------------------------------------

interface LinhaAtendimento {
  id: string;
  profissional_id: string;
  profissional_nome: string;
  servico_id: string;
  servico_nome: string;
  status: string;
  origem: "painel" | "link" | "secretaria";
  cliente_nome: Buffer;
  dia: string;
  hora: string;
  hora_fim: string;
  comecou: boolean;
  duracao_min: number;
}

/**
 * As marcas de pagamento de um atendimento na agenda. Só o pago de verdade sai como `pago`; as
 * outras situações saem com o texto do selo (contestado, devolvido...), que não é pago (R19).
 */
function marcasDoPagamento(
  status: "proposto" | "confirmado",
  fatos: FatosDoPagamento | null,
): Pick<ItemDeAgenda, "aguardandoPagamento" | "pago" | "pagamento"> {
  const aguardando = status === "proposto" ? { aguardandoPagamento: true as const } : {};
  const selo = seloDoPagamento(status, fatos);
  if (selo === null) {
    return aguardando;
  }
  return selo.situacao === "pago"
    ? { ...aguardando, pago: true as const }
    : { ...aguardando, pagamento: selo.texto };
}

const SELECT_ATENDIMENTO = `
  SELECT a.id, a.profissional_id, p.nome AS profissional_nome, a.servico_id, s.nome AS servico_nome,
         a.status, a.origem, a.cliente_nome,
         to_char(lower(a.periodo) AT TIME ZONE e.fuso_horario, 'YYYY-MM-DD') AS dia,
         to_char(lower(a.periodo) AT TIME ZONE e.fuso_horario, 'HH24:MI') AS hora,
         to_char(upper(a.periodo) AT TIME ZONE e.fuso_horario, 'HH24:MI') AS hora_fim,
         (lower(a.periodo) <= clock_timestamp()) AS comecou,
         (extract(epoch FROM upper(a.periodo) - lower(a.periodo)) / 60)::int AS duracao_min
    FROM public.agendamentos a
    JOIN public.profissionais p ON p.empresa_id = a.empresa_id AND p.id = a.profissional_id
    JOIN public.servicos s ON s.empresa_id = a.empresa_id AND s.id = a.servico_id
    JOIN public.empresas e ON e.id = a.empresa_id`;

interface LinhaBloqueio {
  id: string;
  profissional_id: string;
  profissional_nome: string;
  titulo: string;
  dia: string;
  hora: string;
  hora_fim: string;
}

const SELECT_BLOQUEIO = `
  SELECT b.id, b.profissional_id, p.nome AS profissional_nome, b.titulo,
         to_char(lower(b.periodo) AT TIME ZONE e.fuso_horario, 'YYYY-MM-DD') AS dia,
         to_char(lower(b.periodo) AT TIME ZONE e.fuso_horario, 'HH24:MI') AS hora,
         to_char(upper(b.periodo) AT TIME ZONE e.fuso_horario, 'HH24:MI') AS hora_fim
    FROM public.bloqueios b
    JOIN public.profissionais p ON p.empresa_id = b.empresa_id AND p.id = b.profissional_id
    JOIN public.empresas e ON e.id = b.empresa_id`;

// ---------------------------------------------------------------------------------------------
// A fábrica
// ---------------------------------------------------------------------------------------------

export function criarModoDonoAcoes({ comEmpresa, cofre }: OpcoesModoDonoAcoes): ModoDonoAcoes {
  const orcamentos: OrcamentosPainel = criarOrcamentosPainel({
    comEmpresa,
    cofre,
    armazenamento: null,
  });
  const configSecretaria = criarSecretariaConfig({ comEmpresa });
  const secretariaLigar = criarSecretariaLigar({ comEmpresa });
  const conversasDaSecretaria = criarSecretariaConversas({ comEmpresa, cofre });
  const respostasDaSecretaria = criarRespostas({ comEmpresa, cofre });

  /** O cifrador da empresa, pelo cofre. Chame ANTES de `comEmpresa`. `null` = empresa inexistente. */
  async function cifradorDaEmpresa(empresaId: EmpresaId): Promise<CifradorEmpresa | null> {
    try {
      return await cofre.daEmpresa(empresaId);
    } catch (erro) {
      if (erro instanceof ErroEmpresaInexistente) {
        return null;
      }
      throw new ErroModoDono("erro_interno", { cause: erro });
    }
  }

  /** Transação do Modo Dono; erro inesperado vira `erro_interno` (sem texto). */
  async function naEmpresa<T>(
    ctx: ContextoDono,
    fn: (tx: Transacao) => Promise<T>,
    comAtor: boolean,
  ): Promise<T> {
    try {
      const rodar = () => comEmpresa(ctx.empresaId, fn, comAtor ? { atorId: ctx.contaId } : {});
      // Toda gravação do Modo Dono (inclusive a da própria ação) leva o canal na auditoria.
      return await (comAtor ? comCanalDeAuditoria("modo_dono", rodar) : rodar());
    } catch (erro) {
      if (erro instanceof ErroModoDono) {
        throw erro;
      }
      throw new ErroModoDono("erro_interno", { cause: erro });
    }
  }

  function cifrar(
    cifrador: CifradorEmpresa,
    campo: Parameters<CifradorEmpresa["cifrar"]>[0],
    texto: string,
  ): Buffer {
    try {
      return cifrador.cifrar(campo, texto);
    } catch (erro) {
      throw new ErroModoDono("erro_interno", { cause: erro });
    }
  }

  function decifrar(
    cifrador: CifradorEmpresa,
    campo: Parameters<CifradorEmpresa["decifrar"]>[0],
    valor: Buffer,
  ): string {
    try {
      return cifrador.decifrar(campo, valor);
    } catch (erro) {
      if (erro instanceof ErroCifra) {
        throw new ErroModoDono("dado_ilegivel", { cause: erro });
      }
      throw erro;
    }
  }

  /** Decifra para a tela do dono: o que não decifra vira `padrao`, sem derrubar a consulta. */
  function decifrarOu(
    cifrador: CifradorEmpresa,
    campo: Parameters<CifradorEmpresa["decifrar"]>[0],
    valor: Buffer,
    padrao: string,
  ): string {
    try {
      return cifrador.decifrar(campo, valor);
    } catch (erro) {
      if (erro instanceof ErroCifra) {
        return padrao;
      }
      throw erro;
    }
  }

  /** O contexto aponta para uma conversa DESTA pessoa, com a janela aberta? (A RLS limita à empresa.) */
  async function contextoValidoNaTransacao(tx: Transacao, ctx: ContextoDono): Promise<boolean> {
    const { rowCount } = await tx.query(
      `SELECT 1 FROM public.conversas_dono
        WHERE empresa_id = $1 AND id = $2 AND conta_id = $3 AND janela_fim > clock_timestamp()`,
      [ctx.empresaId, ctx.conversaDonoId, ctx.contaId],
    );
    return (rowCount ?? 0) > 0;
  }

  async function contextoValido(ctx: ContextoDono): Promise<boolean> {
    if (lerUuid(ctx.conversaDonoId) === null) {
      return false;
    }
    return naEmpresa(ctx, (tx) => contextoValidoNaTransacao(tx, ctx), false);
  }

  // -------------------------------------------------------------------------------------------
  // Códigos curtos
  // -------------------------------------------------------------------------------------------

  /** Dá (ou acha) o código de cada id, sob a trava `7305` `ref:<conversa>`. `null` = códigos esgotados. */
  async function codigosNaTransacao(
    tx: Transacao,
    ctx: ContextoDono,
    tipo: TipoReferencia,
    ids: readonly string[],
  ): Promise<Map<string, string> | null> {
    const mapa = new Map<string, string>();
    const unicos = [...new Set(ids)];
    if (unicos.length === 0) {
      return mapa;
    }
    await tx.query("SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))", [
      CLASSE_TRAVA_DONO,
      `ref:${ctx.conversaDonoId}`,
    ]);
    const { rows: existentes } = await tx.query<{ alvo_id: string; codigo: string }>(
      `SELECT alvo_id, codigo FROM public.referencias_dono
        WHERE empresa_id = $1 AND conversa_dono_id = $2 AND tipo = $3 AND alvo_id = ANY($4::uuid[])`,
      [ctx.empresaId, ctx.conversaDonoId, tipo, unicos],
    );
    for (const l of existentes) {
      mapa.set(l.alvo_id, l.codigo);
    }
    const faltam = unicos.filter((id) => !mapa.has(id));
    if (faltam.length === 0) {
      return mapa;
    }
    const { rows } = await tx.query<{ n: number }>(
      `SELECT COALESCE(max(substring(codigo FROM 2)::int), 0) AS n FROM public.referencias_dono
        WHERE empresa_id = $1 AND conversa_dono_id = $2 AND tipo = $3`,
      [ctx.empresaId, ctx.conversaDonoId, tipo],
    );
    let n = rows[0]?.n ?? 0;
    // Tudo ou nada: se não cabem todos, nenhum código novo é dado.
    if (n + faltam.length > CODIGO_NUMERO_MAX) {
      return null;
    }
    for (const id of faltam) {
      n += 1;
      const codigo = codigoDe(tipo, n);
      await tx.query(
        `INSERT INTO public.referencias_dono (empresa_id, conversa_dono_id, codigo, tipo, alvo_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [ctx.empresaId, ctx.conversaDonoId, codigo, tipo, id],
      );
      mapa.set(id, codigo);
    }
    return mapa;
  }

  async function registrarCodigos(
    ctx: ContextoDono,
    tipo: TipoReferencia,
    ids: readonly string[],
  ): Promise<ResultadoRegistroDeCodigos> {
    const limpos = ids.map((i) => lerUuid(i));
    if (limpos.some((i) => i === null)) {
      throw new ErroModoDono("dado_invalido");
    }
    return naEmpresa(
      ctx,
      async (tx): Promise<ResultadoRegistroDeCodigos> => {
        if (!(await contextoValidoNaTransacao(tx, ctx))) {
          return { ok: false, motivo: "contexto_invalido" };
        }
        const mapa = await codigosNaTransacao(tx, ctx, tipo, limpos as string[]);
        return mapa === null
          ? { ok: false, motivo: "codigos_esgotados" }
          : { ok: true, codigos: mapa };
      },
      true,
    );
  }

  async function resolverCodigo(
    ctx: ContextoDono,
    codigoBruto: string,
    tipoEsperado: TipoReferencia,
  ): Promise<ResultadoCodigo> {
    const codigo = lerCodigo(codigoBruto);
    if (codigo === null) {
      return { ok: false, motivo: "codigo_desconhecido" };
    }
    // A letra do código já diz o tipo: o código de outro tipo é recusado sem ir ao banco.
    if (tipoDoCodigo(codigo) !== tipoEsperado) {
      const existe = await contextoValido(ctx);
      return { ok: false, motivo: existe ? "codigo_de_outro_tipo" : "contexto_invalido" };
    }
    return naEmpresa(
      ctx,
      async (tx): Promise<ResultadoCodigo> => {
        if (!(await contextoValidoNaTransacao(tx, ctx))) {
          return { ok: false, motivo: "contexto_invalido" };
        }
        const { rows } = await tx.query<{ alvo_id: string }>(
          `SELECT alvo_id FROM public.referencias_dono
            WHERE empresa_id = $1 AND conversa_dono_id = $2 AND codigo = $3 AND tipo = $4`,
          [ctx.empresaId, ctx.conversaDonoId, codigo, tipoEsperado],
        );
        const l = rows[0];
        return l === undefined
          ? { ok: false, motivo: "codigo_desconhecido" }
          : { ok: true, alvoId: l.alvo_id };
      },
      false,
    );
  }

  /** Resolve o código opcional (ausente = `null`). */
  async function resolverOpcional(
    ctx: ContextoDono,
    codigo: string | undefined,
    tipo: TipoReferencia,
  ): Promise<ResultadoCodigo | null> {
    return codigo === undefined ? null : resolverCodigo(ctx, codigo, tipo);
  }

  // -------------------------------------------------------------------------------------------
  // Consultas
  // -------------------------------------------------------------------------------------------

  /** Os atendimentos e bloqueios do dia local, já com o código curto de cada um. */
  async function itensDoDia(
    ctx: ContextoDono,
    dia: string,
    profissionalId: string | null,
    limite: number,
  ): Promise<
    | {
        ok: true;
        itens: ItemDeAgenda[];
        truncado: boolean;
        atendimentos: number;
        bloqueios: number;
      }
    | Recusa<"contexto_invalido" | "codigos_esgotados">
  > {
    const cifrador = await cifradorDaEmpresa(ctx.empresaId);
    const janela = `(SELECT tstzrange(($1::date)::timestamp AT TIME ZONE e2.fuso_horario,
                                      (($1::date) + 1)::timestamp AT TIME ZONE e2.fuso_horario, '[)')
                      FROM public.empresas e2 WHERE e2.id = $2)`;
    const lido = await naEmpresa(
      ctx,
      async (tx) => {
        if (!(await contextoValidoNaTransacao(tx, ctx))) {
          return null;
        }
        const ag = await tx.query<LinhaAtendimento>(
          `${SELECT_ATENDIMENTO}
            WHERE a.empresa_id = $2 AND a.periodo && ${janela}
              AND a.status IN ('proposto', 'confirmado')
              AND ($3::uuid IS NULL OR a.profissional_id = $3::uuid)
            ORDER BY lower(a.periodo), a.id LIMIT $4`,
          [dia, ctx.empresaId, profissionalId, limite + 1],
        );
        const pagamentos = await pagamentosDosAgendamentosNaTransacao(
          tx,
          ctx.empresaId,
          ag.rows.map((l) => l.id),
        );
        const bl = await tx.query<LinhaBloqueio>(
          `${SELECT_BLOQUEIO}
            WHERE b.empresa_id = $2 AND b.periodo && ${janela}
              AND ($3::uuid IS NULL OR b.profissional_id = $3::uuid)
            ORDER BY lower(b.periodo), b.id LIMIT $4`,
          [dia, ctx.empresaId, profissionalId, limite + 1],
        );
        const contagem = await tx.query<{ a: number; b: number }>(
          `SELECT (SELECT count(*)::int FROM public.agendamentos a
                    WHERE a.empresa_id = $2 AND a.periodo && ${janela}
                      AND a.status IN ('proposto', 'confirmado')
                      AND ($3::uuid IS NULL OR a.profissional_id = $3::uuid)) AS a,
                  (SELECT count(*)::int FROM public.bloqueios b
                    WHERE b.empresa_id = $2 AND b.periodo && ${janela}
                      AND ($3::uuid IS NULL OR b.profissional_id = $3::uuid)) AS b`,
          [dia, ctx.empresaId, profissionalId],
        );
        return {
          ag: ag.rows,
          bl: bl.rows,
          total: contagem.rows[0] ?? { a: 0, b: 0 },
          pagamentos,
        };
      },
      false,
    );
    if (lido === null) {
      return { ok: false, motivo: "contexto_invalido" };
    }
    // Decifra FORA da transação: um nome ilegível não derruba a consulta.
    const atendimentos = lido.ag.map((l) => ({
      l,
      cliente:
        cifrador === null
          ? NOME_INDISPONIVEL
          : decifrarOu(cifrador, "agendamentos.cliente_nome", l.cliente_nome, NOME_INDISPONIVEL),
    }));
    const todos = [
      ...atendimentos.map((x) => ({ chave: `${x.l.hora}|${x.l.id}`, x, bloqueio: null })),
      ...lido.bl.map((b) => ({ chave: `${b.hora}|${b.id}`, x: null, bloqueio: b })),
    ].sort((p, q) => (p.chave < q.chave ? -1 : p.chave > q.chave ? 1 : 0));
    const truncado = todos.length > limite;
    const corte = todos.slice(0, limite);
    const idsA = corte.flatMap((t) => (t.x === null ? [] : [t.x.l.id]));
    const idsB = corte.flatMap((t) => (t.bloqueio === null ? [] : [t.bloqueio.id]));
    const codigos = await naEmpresa(
      ctx,
      async (tx) => {
        const a = await codigosNaTransacao(tx, ctx, "agendamento", idsA);
        const b = await codigosNaTransacao(tx, ctx, "bloqueio", idsB);
        return a === null || b === null ? null : { a, b };
      },
      true,
    );
    if (codigos === null) {
      return { ok: false, motivo: "codigos_esgotados" };
    }
    const itens = corte.map((t): ItemDeAgenda => {
      if (t.x !== null) {
        return {
          tipo: "atendimento",
          codigo: codigos.a.get(t.x.l.id) ?? "",
          hora: t.x.l.hora,
          horaFim: t.x.l.hora_fim,
          profissional: t.x.l.profissional_nome,
          servico: t.x.l.servico_nome,
          cliente: t.x.cliente,
          origem: t.x.l.origem,
          titulo: null,
          ...marcasDoPagamento(
            t.x.l.status === "proposto" ? "proposto" : "confirmado",
            lido.pagamentos.get(t.x.l.id) ?? null,
          ),
        };
      }
      const b = t.bloqueio as LinhaBloqueio;
      return {
        tipo: "bloqueio",
        codigo: codigos.b.get(b.id) ?? "",
        hora: b.hora,
        horaFim: b.hora_fim,
        profissional: b.profissional_nome,
        servico: null,
        cliente: null,
        origem: null,
        titulo: b.titulo,
      };
    });
    return {
      ok: true,
      itens,
      truncado,
      atendimentos: lido.total.a,
      bloqueios: lido.total.b,
    };
  }

  async function profissionalOpcional(
    ctx: ContextoDono,
    codigo: string | undefined,
  ): Promise<{ ok: true; id: string | null } | Recusa> {
    const r = await resolverOpcional(ctx, codigo, "profissional");
    if (r === null) {
      return { ok: true, id: null };
    }
    return r.ok ? { ok: true, id: r.alvoId } : { ok: false, motivo: r.motivo };
  }

  async function verAgenda(
    ctx: ContextoDono,
    diaBruto: string,
    profissionalCodigo?: string,
  ): Promise<ResultadoVerAgenda> {
    const dia = lerDia(diaBruto);
    if (dia === null) {
      return { ok: false, motivo: "dado_invalido" };
    }
    const p = await profissionalOpcional(ctx, profissionalCodigo);
    if (!p.ok) {
      return p;
    }
    const r = await itensDoDia(ctx, dia, p.id, AGENDA_ITENS_MAX);
    return r.ok ? { ok: true, dia, itens: r.itens, truncado: r.truncado } : r;
  }

  async function verHorariosLivres(
    ctx: ContextoDono,
    diaBruto: string,
    profissionalCodigo?: string,
    servicoCodigo?: string,
  ): Promise<ResultadoVerLivres> {
    const dia = lerDia(diaBruto);
    if (dia === null) {
      return { ok: false, motivo: "dado_invalido" };
    }
    const p = await profissionalOpcional(ctx, profissionalCodigo);
    if (!p.ok) {
      return p;
    }
    const s = await resolverOpcional(ctx, servicoCodigo, "servico");
    if (s !== null && !s.ok) {
      return { ok: false, motivo: s.motivo };
    }
    if (!(await contextoValido(ctx))) {
      return { ok: false, motivo: "contexto_invalido" };
    }
    const todos = await listarProfissionais(ctx.empresaId);
    const alvos = todos.filter((x) => x.ativo && (p.id === null || x.id === p.id));
    if (p.id !== null && alvos.length === 0) {
      return { ok: false, motivo: "alvo_nao_encontrado" };
    }
    let servico: { codigo: string; nome: string; id: string } | null = null;
    if (s !== null) {
      // Serviço desativado tem código (ver_configuracao): responde "servico_inativo" (D41), não
      // "liste de novo", que faria o modelo repetir sem fim.
      const achado = await naEmpresa(
        ctx,
        async (tx) => {
          const { rows } = await tx.query<{ nome: string; ativo: boolean }>(
            "SELECT nome, ativo FROM public.servicos WHERE empresa_id = $1 AND id = $2",
            [ctx.empresaId, s.alvoId],
          );
          return rows[0] ?? null;
        },
        false,
      );
      if (achado === null) {
        return { ok: false, motivo: "alvo_nao_encontrado" };
      }
      if (!achado.ativo) {
        return { ok: false, motivo: "servico_inativo" };
      }
      servico = { codigo: lerCodigo(servicoCodigo) ?? "", nome: achado.nome, id: s.alvoId };
    }
    const porProfissional: Array<{ id: string; nome: string; rotulos: string[] }> = [];
    for (const x of alvos) {
      if (servico !== null && !x.servicoIds.includes(servico.id)) {
        porProfissional.push({ id: x.id, nome: x.nome, rotulos: [] });
        continue;
      }
      const livres = await horariosLivres(ctx.empresaId, {
        profissionalId: x.id,
        dia,
        ...(servico === null
          ? { duracaoMin: FAIXA_LIVRE_PASSO_MINUTOS, passoMin: FAIXA_LIVRE_PASSO_MINUTOS }
          : { servicoId: servico.id }),
      });
      porProfissional.push({ id: x.id, nome: x.nome, rotulos: livres.map((h) => h.rotulo) });
    }
    const codigos = await registrarCodigos(
      ctx,
      "profissional",
      porProfissional.map((x) => x.id),
    );
    if (!codigos.ok) {
      return codigos;
    }
    return {
      ok: true,
      dia,
      servico: servico === null ? null : { codigo: servico.codigo, nome: servico.nome },
      profissionais: porProfissional.map((x) => ({
        profissional: x.nome,
        codigo: codigos.codigos.get(x.id) ?? "",
        inicios: servico === null ? [] : x.rotulos,
        faixas: servico === null ? faixasDeInicios(x.rotulos, FAIXA_LIVRE_PASSO_MINUTOS) : [],
      })),
    };
  }

  async function verServicosEEquipe(ctx: ContextoDono): Promise<ResultadoVerEquipe> {
    if (!(await contextoValido(ctx))) {
      return { ok: false, motivo: "contexto_invalido" };
    }
    const servicos = await naEmpresa(
      ctx,
      async (tx) => {
        const { rows } = await tx.query<{
          id: string;
          nome: string;
          duracao_min: number;
          preco_centavos: number;
          tipo_preco: TipoPreco;
        }>(
          `SELECT id, nome, duracao_min, preco_centavos, tipo_preco FROM public.servicos
            WHERE empresa_id = $1 AND ativo ORDER BY lower(nome), id`,
          [ctx.empresaId],
        );
        return rows;
      },
      false,
    );
    const profissionais = (await listarProfissionais(ctx.empresaId)).filter((p) => p.ativo);
    const cs = await registrarCodigos(
      ctx,
      "servico",
      servicos.map((s) => s.id),
    );
    if (!cs.ok) {
      return cs;
    }
    const cp = await registrarCodigos(
      ctx,
      "profissional",
      profissionais.map((p) => p.id),
    );
    if (!cp.ok) {
      return cp;
    }
    return {
      ok: true,
      servicos: servicos.map((s) => ({
        codigo: cs.codigos.get(s.id) ?? "",
        nome: s.nome,
        duracaoMin: s.duracao_min,
        preco: formatarReais(s.preco_centavos),
        tipoPreco: s.tipo_preco,
      })),
      profissionais: profissionais.map((p) => ({
        codigo: cp.codigos.get(p.id) ?? "",
        nome: p.nome,
        servicos: p.servicoIds.flatMap((id) => {
          const c = cs.codigos.get(id);
          return c === undefined ? [] : [c];
        }),
      })),
    };
  }

  async function verPendencias(ctx: ContextoDono): Promise<ResultadoVerPendencias> {
    if (!(await contextoValido(ctx))) {
      return { ok: false, motivo: "contexto_invalido" };
    }
    const lista = await orcamentos.listarOrcamentos(
      ctx.empresaId,
      "esperando",
      PENDENCIAS_ITENS_MAX,
    );
    const detalhes = (
      await Promise.all(lista.map((o) => orcamentos.lerOrcamento(ctx.empresaId, o.id)))
    ).flatMap((d) => (d === null || d.estado !== "esperando_dono" ? [] : [d]));
    const cifrador = await cifradorDaEmpresa(ctx.empresaId);
    const perguntas = await respostasDaSecretaria.perguntasEsperando(
      ctx.empresaId,
      PENDENCIAS_ITENS_MAX,
    );
    const lidas = await naEmpresa(
      ctx,
      async (tx) => {
        const dias = await tx.query<{ id: string; dia: string }>(
          `SELECT o.id, to_char(o.criado_em AT TIME ZONE e.fuso_horario, 'DD/MM') AS dia
             FROM public.orcamentos o JOIN public.empresas e ON e.id = o.empresa_id
            WHERE o.empresa_id = $1 AND o.id = ANY($2::uuid[])`,
          [ctx.empresaId, detalhes.map((d) => d.id)],
        );
        const fuso = await tx.query<{ fuso_horario: string }>(
          "SELECT fuso_horario FROM public.empresas WHERE id = $1",
          [ctx.empresaId],
        );
        const conversas = await tx.query<{
          id: string;
          motivo_dono: string;
          hora: string;
          resumo: Buffer | null;
        }>(
          `SELECT c.id, c.motivo_dono, a.resumo,
                  to_char(a.criado_em AT TIME ZONE e.fuso_horario, 'HH24:MI') AS hora
             FROM public.conversas c
             JOIN public.avisos_dono a ON a.empresa_id = c.empresa_id AND a.conversa_id = c.id
                                      AND a.tipo = 'precisa_do_dono' AND a.resolvido_em IS NULL
             JOIN public.empresas e ON e.id = c.empresa_id
            WHERE c.empresa_id = $1 AND c.estado = 'precisa_do_dono'
            ORDER BY a.criado_em DESC, c.id DESC LIMIT $2`,
          [ctx.empresaId, PENDENCIAS_ITENS_MAX],
        );
        return {
          dias: dias.rows,
          conversas: conversas.rows,
          fuso: fuso.rows[0]?.fuso_horario ?? "",
        };
      },
      false,
    );
    const co = await registrarCodigos(
      ctx,
      "orcamento",
      detalhes.map((d) => d.id),
    );
    if (!co.ok) {
      return co;
    }
    const cc = await registrarCodigos(
      ctx,
      "conversa",
      lidas.conversas.map((c) => c.id),
    );
    if (!cc.ok) {
      return cc;
    }
    const cq = await registrarCodigos(
      ctx,
      "pergunta",
      perguntas.map((p) => p.id),
    );
    if (!cq.ok) {
      return cq;
    }
    const diaDe = new Map(lidas.dias.map((d) => [d.id, d.dia]));
    return {
      ok: true,
      orcamentos: detalhes.map((d) => ({
        codigo: co.codigos.get(d.id) ?? "",
        origem: d.origem,
        servico: d.servico?.nome ?? null,
        precoDeTabela:
          d.tipoPreco === null || d.precoTabelaCentavos === null
            ? null
            : rotuloDoPreco(d.tipoPreco, d.precoTabelaCentavos),
        percentualPedido: d.percentualPedido,
        descricao: d.descricao === null ? null : cortar(d.descricao, DESCRICAO_TRECHO_MAX),
        dia: diaDe.get(d.id) ?? "",
        fotos: d.fotos.length,
        teste: d.teste,
      })),
      conversas: lidas.conversas.map((c) => ({
        codigo: cc.codigos.get(c.id) ?? "",
        motivo: c.motivo_dono,
        resumo:
          c.resumo === null || cifrador === null
            ? "resumo indisponível"
            : decifrarOu(cifrador, "avisos_dono.resumo", c.resumo, "resumo indisponível"),
        hora: c.hora,
      })),
      ...(perguntas.length === 0
        ? {}
        : {
            perguntasDeClientes: {
              itens: perguntas.map((p) => ({
                codigo: cq.codigos.get(p.id) ?? "",
                pergunta: p.pergunta,
                dia: new Intl.DateTimeFormat("pt-BR", {
                  timeZone: lidas.fuso,
                  day: "2-digit",
                  month: "2-digit",
                }).format(p.criadaEm),
                clienteAindaRecebe: p.janelaAberta,
                teste: p.teste,
              })),
              aviso: AVISO_PERGUNTAS_DE_CLIENTES,
            },
          }),
    };
  }

  /** As respostas guardadas ATIVAS, com código R (na ordem de `todasAsRespostas`), e quantas estão desativadas. */
  async function verRespostas(ctx: ContextoDono): Promise<ResultadoVerRespostas> {
    if (!(await contextoValido(ctx))) {
      return { ok: false, motivo: "contexto_invalido" };
    }
    const { respostas } = await respostasDaSecretaria.todasAsRespostas(ctx.empresaId);
    const ativas = respostas.filter((r) => r.ativa);
    const cr = await registrarCodigos(
      ctx,
      "resposta",
      ativas.map((r) => r.id),
    );
    if (!cr.ok) {
      return cr;
    }
    return {
      ok: true,
      respostas: ativas.map((r) => ({
        codigo: cr.codigos.get(r.id) ?? "",
        pergunta: r.pergunta,
        texto: r.texto,
      })),
      desativadas: respostas.length - ativas.length,
    };
  }

  /** A pergunta do código Q desta conversa: só se ainda estiver esperando. A leitura não grava nada. */
  async function lerPerguntaDoCodigo(
    ctx: ContextoDono,
    codigo: string,
  ): Promise<ResultadoLerPergunta> {
    const r = await resolverCodigo(ctx, codigo, "pergunta");
    if (!r.ok) {
      return r;
    }
    const p = await respostasDaSecretaria.perguntaPorId(ctx.empresaId, r.alvoId);
    if (p === null) {
      return { ok: false, motivo: "alvo_nao_encontrado" };
    }
    if (p.estado !== "esperando") {
      return { ok: false, motivo: "alvo_ja_decidido" };
    }
    return {
      ok: true,
      id: r.alvoId,
      pergunta: p.pergunta,
      legivel: p.legivel,
      janelaAberta: p.janelaAberta,
    };
  }

  /** A resposta guardada do código R desta conversa, ativa ou não. A leitura não grava nada. */
  async function lerRespostaDoCodigo(
    ctx: ContextoDono,
    codigo: string,
  ): Promise<ResultadoLerResposta> {
    const r = await resolverCodigo(ctx, codigo, "resposta");
    if (!r.ok) {
      return r;
    }
    const x = await respostasDaSecretaria.respostaPorId(ctx.empresaId, r.alvoId);
    if (x === null) {
      return { ok: false, motivo: "alvo_nao_encontrado" };
    }
    return { ok: true, id: r.alvoId, pergunta: x.pergunta, texto: x.texto, ativa: x.ativa };
  }

  async function resumoDoDia(ctx: ContextoDono, diaBruto?: string): Promise<ResultadoResumoDoDia> {
    if (!(await contextoValido(ctx))) {
      return { ok: false, motivo: "contexto_invalido" };
    }
    const dia = diaBruto === undefined ? await diaDeHoje(ctx.empresaId) : lerDia(diaBruto);
    if (dia === null) {
      return { ok: false, motivo: "dado_invalido" };
    }
    const r = await itensDoDia(ctx, dia, null, AGENDA_ITENS_MAX);
    if (!r.ok) {
      return r;
    }
    // Os próximos: atendimentos que ainda não terminaram, por hora (no dia de hoje; em outro dia, os primeiros).
    const hoje = await diaDeHoje(ctx.empresaId);
    const horaAgora =
      dia === hoje
        ? await naEmpresa(
            ctx,
            async (tx) => {
              const { rows } = await tx.query<{ h: string }>(
                `SELECT to_char(clock_timestamp() AT TIME ZONE fuso_horario, 'HH24:MI') AS h
                   FROM public.empresas WHERE id = $1`,
                [ctx.empresaId],
              );
              return rows[0]?.h ?? null;
            },
            false,
          )
        : null;
    const proximos = r.itens
      .filter((i) => i.tipo === "atendimento" && (horaAgora === null || i.horaFim > horaAgora))
      .slice(0, 5);
    const pendentes = await naEmpresa(
      ctx,
      async (tx) => {
        const { rows } = await tx.query<{ o: number; c: number }>(
          `SELECT (SELECT count(*)::int FROM public.orcamentos
                    WHERE empresa_id = $1 AND estado = 'esperando_dono') AS o,
                  (SELECT count(*)::int FROM public.conversas
                    WHERE empresa_id = $1 AND estado = 'precisa_do_dono') AS c`,
          [ctx.empresaId],
        );
        return rows[0] ?? { o: 0, c: 0 };
      },
      false,
    );
    return {
      ok: true,
      dia,
      atendimentos: r.atendimentos,
      bloqueios: r.bloqueios,
      proximos,
      orcamentosEsperando: pendentes.o,
      conversasCaladas: pendentes.c,
      perguntasEsperando: await respostasDaSecretaria.contarPerguntas(ctx.empresaId),
    };
  }

  // -------------------------------------------------------------------------------------------
  // Preparar
  // -------------------------------------------------------------------------------------------

  /** Os alvos pedidos pelo código, lidos pelo `id` (RLS da empresa). */
  async function lerAtendimento(
    ctx: ContextoDono,
    id: string,
  ): Promise<{ l: LinhaAtendimento; cliente: string } | null> {
    const cifrador = await cifradorDaEmpresa(ctx.empresaId);
    const l = await naEmpresa(
      ctx,
      async (tx) => {
        const { rows } = await tx.query<LinhaAtendimento>(
          `${SELECT_ATENDIMENTO} WHERE a.empresa_id = $1 AND a.id = $2`,
          [ctx.empresaId, id],
        );
        return rows[0] ?? null;
      },
      false,
    );
    if (l === null) {
      return null;
    }
    return {
      l,
      cliente:
        cifrador === null
          ? NOME_INDISPONIVEL
          : decifrarOu(cifrador, "agendamentos.cliente_nome", l.cliente_nome, NOME_INDISPONIVEL),
    };
  }

  /**
   * O instante é um horário livre para a duração? Pelo MESMO predicado da grade (funcionamento,
   * pausa, bloqueio, agendamento, antecedência e passado), com passo de 1 minuto: o painel aceita
   * qualquer minuto, então o Modo Dono também. É um aviso: a trava de verdade é a da execução.
   */
  async function horarioLivre(
    ctx: ContextoDono,
    profissionalId: string,
    dia: string,
    duracaoMin: number,
    inicio: Date,
    ignorarAgendamentoId?: string,
  ): Promise<boolean> {
    const livres = await horariosLivres(ctx.empresaId, {
      profissionalId,
      dia,
      duracaoMin,
      passoMin: 1,
      ...(ignorarAgendamentoId === undefined ? {} : { ignorarAgendamentoId }),
    });
    return livres.some((h) => h.inicio.getTime() === inicio.getTime());
  }

  /**
   * Guarda a ação `aberta`: confere a vez do turno, descarta a aberta anterior, grava a mensagem do
   * resumo (autor `secretaria`, texto = resumo) e a ação com `dados` e `resumo` cifrados, tudo numa
   * transação sob a trava `mensagens_dono:<conversa>`. O `seq_resumo` é o `seq` real dessa
   * mensagem: uma mensagem do dono gravada em paralelo nunca o ocupa.
   */
  async function guardarAcao(
    vez: VezDono,
    tipo: TipoAcao,
    dados: DadosDaAcao,
    resumoSemFecho: string,
    fila?: FilaDaAcao,
  ): Promise<ResultadoPreparo> {
    // O fecho é o da ação: a resposta com envio leva o de "só desta vez" (PR C, etapa 1).
    const resumo = `${resumoSemFecho} ${fechoDaAcao(tipo, dados.tipo === "guardar_resposta" && dados.enviar)}`;
    // D74: a fila vai na chave `fila` dos dados (cifrados, imutáveis). Sem pedido na fila e sem ser
    // uma ação da fila, a chave não entra: o JSON fica como era antes da fatia.
    let filaValida: FilaDaAcao | null = null;
    if (fila !== undefined) {
      filaValida = lerFila(fila);
      if (filaValida === null) {
        return { ok: false, motivo: "dado_invalido" };
      }
    }
    const json = JSON.stringify(
      filaValida !== null && (filaValida.pedidos.length > 0 || filaValida.daFila)
        ? { ...dados, fila: filaValida }
        : dados,
    );
    if (
      [...resumo].length > RESUMO_ACAO_MAX ||
      Buffer.byteLength(resumo, "utf8") > RESUMO_ACAO_MAX_BYTES ||
      [...json].length > DADOS_ACAO_MAX
    ) {
      return { ok: false, motivo: "dado_invalido" };
    }
    const cifrador = await cifradorDaEmpresa(vez.empresaId);
    if (cifrador === null) {
      return { ok: false, motivo: "contexto_invalido" };
    }
    const dadosCifrados = cifrar(cifrador, "acoes_dono.dados", json);
    const resumoCifrado = cifrar(cifrador, "acoes_dono.resumo", resumo);
    const mensagemCifrada = cifrar(cifrador, "mensagens_dono.texto", resumo);
    return naEmpresa(
      vez,
      async (tx): Promise<ResultadoPreparo> => {
        if (!(await contextoValidoNaTransacao(tx, vez))) {
          return { ok: false, motivo: "contexto_invalido" };
        }
        // A vez do turno, igual à de `gravarMensagemSecretaria`: só quem a tem grava a mensagem da
        // secretária. A linha da conversa é travada antes da trava das mensagens (mesma ordem).
        const comVez = await tx.query(
          `SELECT 1 FROM public.conversas_dono
            WHERE empresa_id = $1 AND id = $2 AND conta_id = $3 AND turno_id = $4
              AND turno_desde > clock_timestamp() - make_interval(mins => $5::int)
              FOR NO KEY UPDATE`,
          [vez.empresaId, vez.conversaDonoId, vez.contaId, vez.turnoId, VEZ_VALIDADE_MINUTOS],
        );
        if (!comVez.rowCount) {
          return { ok: false, motivo: "vez_perdida" };
        }
        // A trava das mensagens da conversa serializa dois preparos e a gravação do `seq` do resumo.
        const seq = await proximoSeqNaTransacao(
          tx,
          "mensagens_dono",
          vez.empresaId,
          vez.conversaDonoId,
        );
        const executando = await tx.query(
          `SELECT 1 FROM public.acoes_dono
            WHERE empresa_id = $1 AND conversa_dono_id = $2 AND estado = 'executando'`,
          [vez.empresaId, vez.conversaDonoId],
        );
        if (executando.rowCount) {
          return { ok: false, motivo: "acao_em_execucao" };
        }
        await tx.query("SAVEPOINT guardar_acao");
        try {
          await tx.query(
            `UPDATE public.acoes_dono SET estado = 'descartada'
              WHERE empresa_id = $1 AND conversa_dono_id = $2 AND estado = 'aberta'`,
            [vez.empresaId, vez.conversaDonoId],
          );
          const { rows } = await tx.query<{ id: string; expira_em: Date }>(
            `INSERT INTO public.acoes_dono
               (empresa_id, conversa_dono_id, conta_id, tipo, dados, resumo, seq_resumo)
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, expira_em`,
            [
              vez.empresaId,
              vez.conversaDonoId,
              vez.contaId,
              tipo,
              dadosCifrados,
              resumoCifrado,
              seq,
            ],
          );
          const l = rows[0];
          if (l === undefined) {
            throw new Error("sem_linha");
          }
          await tx.query(
            `INSERT INTO public.mensagens_dono (empresa_id, conversa_dono_id, seq, autor, texto)
             VALUES ($1, $2, $3, 'secretaria', $4)`,
            [vez.empresaId, vez.conversaDonoId, seq, mensagemCifrada],
          );
          return { ok: true, acaoId: l.id, tipo, resumo, expiraEm: l.expira_em, seqResumo: seq };
        } catch (erro) {
          // 23505: o "sim" consumiu a ação (`aberta` para `executando`) depois da conferência acima
          // e o índice de uma ação ativa por conversa barrou a nova. Nada fica gravado.
          if (codigoPg(erro) !== "23505") {
            throw erro;
          }
          await tx.query("ROLLBACK TO SAVEPOINT guardar_acao");
          return { ok: false, motivo: "acao_em_execucao" };
        }
      },
      true,
    );
  }

  async function profissionalAtivo(
    ctx: ContextoDono,
    id: string,
  ): Promise<
    | { ok: true; nome: string; servicoIds: readonly string[] }
    | Recusa<"alvo_nao_encontrado" | "profissional_inativo">
  > {
    const p = (await listarProfissionais(ctx.empresaId)).find((x) => x.id === id);
    if (p === undefined) {
      return { ok: false, motivo: "alvo_nao_encontrado" };
    }
    return p.ativo
      ? { ok: true, nome: p.nome, servicoIds: p.servicoIds }
      : { ok: false, motivo: "profissional_inativo" };
  }

  async function prepararBloqueio(
    ctx: VezDono,
    e: EntradaBloqueio,
    fila?: FilaDaAcao,
  ): Promise<ResultadoPreparo> {
    const dia = lerDia(e.dia);
    const titulo = lerTextoOpcional(e.titulo, TITULO_BLOQUEIO_MAX);
    if (dia === null || !ehHoraLocal(e.inicio) || !ehHoraLocal(e.fim) || titulo === undefined) {
      return { ok: false, motivo: "dado_invalido" };
    }
    const r = await resolverCodigo(ctx, e.profissional, "profissional");
    if (!r.ok) {
      return r;
    }
    const p = await profissionalAtivo(ctx, r.alvoId);
    if (!p.ok) {
      return p;
    }
    const inicio = await instanteLocal(ctx.empresaId, dia, e.inicio);
    const fim = await instanteLocal(ctx.empresaId, dia, e.fim);
    if (inicio === null || fim === null) {
      return { ok: false, motivo: "dado_invalido" };
    }
    const minutos = (fim.getTime() - inicio.getTime()) / 60_000;
    if (minutos < BLOQUEIO_MIN_MINUTOS || minutos > BLOQUEIO_MAX_MINUTOS) {
      return { ok: false, motivo: "bloqueio_duracao" };
    }
    const tituloFinal = titulo ?? TITULO_BLOQUEIO_PADRAO;
    const quando = `${rotuloDoDia(dia)}, ${rotuloDaHora(e.inicio)} às ${rotuloDaHora(e.fim)}`;
    return guardarAcao(
      ctx,
      "bloquear",
      {
        tipo: "bloquear",
        profissionalId: r.alvoId,
        inicio: inicio.toISOString(),
        fim: fim.toISOString(),
        titulo: tituloFinal,
        rotulo: `${p.nome}, ${quando}`,
      },
      `Bloquear a agenda de ${p.nome}: ${quando}. Título: ${tituloFinal}.`,
      fila,
    );
  }

  async function prepararDesbloqueio(
    ctx: VezDono,
    e: EntradaDesbloqueio,
    fila?: FilaDaAcao,
  ): Promise<ResultadoPreparo> {
    const r = await resolverCodigo(ctx, e.bloqueio, "bloqueio");
    if (!r.ok) {
      return r;
    }
    const b = await naEmpresa(
      ctx,
      async (tx) => {
        const { rows } = await tx.query<LinhaBloqueio>(
          `${SELECT_BLOQUEIO} WHERE b.empresa_id = $1 AND b.id = $2`,
          [ctx.empresaId, r.alvoId],
        );
        return rows[0] ?? null;
      },
      false,
    );
    if (b === null) {
      return { ok: false, motivo: "alvo_nao_encontrado" };
    }
    const quando = `${rotuloDoDia(b.dia)}, ${rotuloDaHora(b.hora)} às ${rotuloDaHora(b.hora_fim)}`;
    return guardarAcao(
      ctx,
      "desbloquear",
      { tipo: "desbloquear", bloqueioId: b.id, rotulo: `${b.profissional_nome}, ${quando}` },
      `Desbloquear a agenda de ${b.profissional_nome}: ${quando} (${b.titulo}).`,
      fila,
    );
  }

  async function prepararMarcacao(
    ctx: VezDono,
    e: EntradaMarcacao,
    fila?: FilaDaAcao,
  ): Promise<ResultadoPreparo> {
    const dia = lerDia(e.dia);
    const nome = lerTextoObrigatorio(e.clienteNome, CLIENTE_NOME_MAX);
    if (dia === null || !ehHoraLocal(e.hora) || nome === null) {
      return { ok: false, motivo: "dado_invalido" };
    }
    const rp = await resolverCodigo(ctx, e.profissional, "profissional");
    if (!rp.ok) {
      return rp;
    }
    const rs = await resolverCodigo(ctx, e.servico, "servico");
    if (!rs.ok) {
      return rs;
    }
    const p = await profissionalAtivo(ctx, rp.alvoId);
    if (!p.ok) {
      return p;
    }
    const servico = await naEmpresa(
      ctx,
      async (tx) => {
        const { rows } = await tx.query<{
          nome: string;
          duracao_min: number;
          preco_centavos: number;
          ativo: boolean;
        }>(
          `SELECT nome, duracao_min, preco_centavos, ativo FROM public.servicos
            WHERE empresa_id = $1 AND id = $2`,
          [ctx.empresaId, rs.alvoId],
        );
        return rows[0] ?? null;
      },
      false,
    );
    if (servico === null) {
      return { ok: false, motivo: "alvo_nao_encontrado" };
    }
    if (!servico.ativo) {
      return { ok: false, motivo: "servico_inativo" };
    }
    if (!p.servicoIds.includes(rs.alvoId)) {
      return { ok: false, motivo: "profissional_nao_faz_servico" };
    }
    const inicio = await instanteLocal(ctx.empresaId, dia, e.hora);
    if (inicio === null) {
      return { ok: false, motivo: "dado_invalido" };
    }
    if (!(await horarioLivre(ctx, rp.alvoId, dia, servico.duracao_min, inicio))) {
      return { ok: false, motivo: "horario_indisponivel" };
    }
    const quando = `${rotuloDoDia(dia)}, ${rotuloDaHora(e.hora)}`;
    return guardarAcao(
      ctx,
      "marcar",
      {
        tipo: "marcar",
        profissionalId: rp.alvoId,
        servicoId: rs.alvoId,
        inicio: inicio.toISOString(),
        clienteNome: nome,
        rotulo: `${nome}, ${servico.nome} com ${p.nome}, ${quando}`,
      },
      `Marcar ${nome}: ${servico.nome} com ${p.nome}, ${quando} (${formatarReais(servico.preco_centavos)}).`,
      fila,
    );
  }

  async function atendimentoAbertoParaMudar(
    ctx: ContextoDono,
    codigo: string,
  ): Promise<
    | { ok: true; l: LinhaAtendimento; cliente: string }
    | Recusa<
        | "codigo_desconhecido"
        | "codigo_de_outro_tipo"
        | "contexto_invalido"
        | "alvo_nao_encontrado"
        | "alvo_ja_decidido"
        | "alvo_ja_comecou"
        | "aguardando_pagamento"
      >
  > {
    const r = await resolverCodigo(ctx, codigo, "agendamento");
    if (!r.ok) {
      return r;
    }
    const a = await lerAtendimento(ctx, r.alvoId);
    if (a === null) {
      return { ok: false, motivo: "alvo_nao_encontrado" };
    }
    // Reserva que espera o pagamento: não está decidida, só ainda não foi paga. Ela se libera sozinha
    // (ou o painel cancela já), e a mensagem diz isso, em vez de "já foi decidido".
    if (a.l.status === "proposto") {
      return { ok: false, motivo: "aguardando_pagamento" };
    }
    if (a.l.status !== "confirmado") {
      return { ok: false, motivo: "alvo_ja_decidido" };
    }
    if (a.l.comecou) {
      return { ok: false, motivo: "alvo_ja_comecou" };
    }
    return { ok: true, l: a.l, cliente: a.cliente };
  }

  async function prepararRemarcacao(
    ctx: VezDono,
    e: EntradaRemarcacao,
    fila?: FilaDaAcao,
  ): Promise<ResultadoPreparo> {
    const dia = lerDia(e.dia);
    if (dia === null || !ehHoraLocal(e.hora)) {
      return { ok: false, motivo: "dado_invalido" };
    }
    const a = await atendimentoAbertoParaMudar(ctx, e.agendamento);
    if (!a.ok) {
      return a;
    }
    const destino = await profissionalOpcional(ctx, e.profissional);
    if (!destino.ok) {
      return destino;
    }
    const profissionalId = destino.id ?? a.l.profissional_id;
    const p = await profissionalAtivo(ctx, profissionalId);
    if (!p.ok) {
      return p;
    }
    if (profissionalId !== a.l.profissional_id && !p.servicoIds.includes(a.l.servico_id)) {
      return { ok: false, motivo: "profissional_nao_faz_servico" };
    }
    const inicio = await instanteLocal(ctx.empresaId, dia, e.hora);
    if (inicio === null) {
      return { ok: false, motivo: "dado_invalido" };
    }
    if (!(await horarioLivre(ctx, profissionalId, dia, a.l.duracao_min, inicio, a.l.id))) {
      return { ok: false, motivo: "horario_indisponivel" };
    }
    const de = `${rotuloDoDia(a.l.dia)}, ${rotuloDaHora(a.l.hora)}`;
    const para = `${rotuloDoDia(dia)}, ${rotuloDaHora(e.hora)}`;
    const com = profissionalId === a.l.profissional_id ? "" : ` com ${p.nome}`;
    return guardarAcao(
      ctx,
      "remarcar",
      {
        tipo: "remarcar",
        agendamentoId: a.l.id,
        profissionalId,
        novoInicio: inicio.toISOString(),
        rotulo: `${a.cliente}, ${a.l.servico_nome}, ${para}${com}`,
      },
      `Remarcar ${a.cliente} (${a.l.servico_nome}): de ${de} para ${para}${com}.`,
      fila,
    );
  }

  async function prepararCancelamento(
    ctx: VezDono,
    e: EntradaCancelamento,
    fila?: FilaDaAcao,
  ): Promise<ResultadoPreparo> {
    const motivo = lerTextoOpcional(e.motivo, MOTIVO_CANCELAMENTO_MAX);
    if (motivo === undefined) {
      return { ok: false, motivo: "dado_invalido" };
    }
    const a = await atendimentoAbertoParaMudar(ctx, e.agendamento);
    if (!a.ok) {
      return a;
    }
    // Lidos depois do status (ele vem de `atendimentoAbertoParaMudar`): o resumo e o `visto` saem
    // do mesmo retrato dos pagamentos.
    const fatos = await naEmpresa(
      ctx,
      async (tx) =>
        (await pagamentosDosAgendamentosNaTransacao(tx, ctx.empresaId, [a.l.id])).get(a.l.id) ??
        null,
      false,
    );
    const quando = `${rotuloDoDia(a.l.dia)}, ${rotuloDaHora(a.l.hora)}`;
    const aviso = avisoAoCancelar("confirmado", fatos);
    return guardarAcao(
      ctx,
      "cancelar",
      {
        tipo: "cancelar",
        agendamentoId: a.l.id,
        motivo,
        rotulo: `${a.cliente}, ${a.l.servico_nome}, ${quando}`,
        visto: situacaoDoHorario("confirmado", pagamentoQueConfirmou(fatos) !== null),
      },
      `Cancelar o atendimento de ${a.cliente} (${a.l.servico_nome}), ${quando}.${
        motivo === null ? "" : ` Motivo: ${motivo}.`
      }${aviso === null ? "" : ` ${aviso}`}`,
      fila,
    );
  }

  /** O pedido de orçamento ainda esperando o dono, lido pelo painel (mesma regra da tela). */
  async function orcamentoEsperando(ctx: ContextoDono, codigo: string) {
    const r = await resolverCodigo(ctx, codigo, "orcamento");
    if (!r.ok) {
      return r;
    }
    const o = await orcamentos.lerOrcamento(ctx.empresaId, r.alvoId);
    if (o === null) {
      return { ok: false, motivo: "alvo_nao_encontrado" } as const;
    }
    if (o.estado !== "esperando_dono") {
      return { ok: false, motivo: "alvo_ja_decidido" } as const;
    }
    return { ok: true, o } as const;
  }

  async function prepararAprovacao(
    ctx: VezDono,
    e: EntradaAprovacao,
    fila?: FilaDaAcao,
  ): Promise<ResultadoPreparo> {
    const valor = lerValorCentavos(e.valorCentavos);
    if (valor === null || valor < 1 || valor > VALOR_ORCAMENTO_MAX_CENTAVOS) {
      return { ok: false, motivo: "valor_invalido" };
    }
    let dias: number | null;
    if (e.validadeDias === undefined) {
      dias = (await orcamentos.lerRegras(ctx.empresaId)).validadeDias;
    } else {
      dias = lerValidadeDias(e.validadeDias);
    }
    if (dias === null) {
      return { ok: false, motivo: "validade_invalida" };
    }
    const alvo = await orcamentoEsperando(ctx, e.orcamento);
    if (!alvo.ok) {
      return alvo;
    }
    const ate = await naEmpresa(
      ctx,
      async (tx) => {
        const { rows } = await tx.query<{ ate: string }>(
          `SELECT to_char((clock_timestamp() AT TIME ZONE fuso_horario)::date + $2::int, 'DD/MM') AS ate
             FROM public.empresas WHERE id = $1`,
          [ctx.empresaId, dias],
        );
        return rows[0]?.ate ?? null;
      },
      false,
    );
    if (ate === null) {
      return { ok: false, motivo: "contexto_invalido" };
    }
    const tom = (await configSecretaria.lerConfigSecretaria(ctx.empresaId)).tom;
    const servico = alvo.o.servico?.nome ?? null;
    const aoCliente = textoValorAprovado(tom, { servico, valorCentavos: valor, ate });
    return guardarAcao(
      ctx,
      "aprovar_orcamento",
      {
        tipo: "aprovar_orcamento",
        orcamentoId: alvo.o.id,
        valorCentavos: valor,
        validadeDias: dias,
        rotulo: `${servico ?? "pedido especial"} por ${formatarReais(valor)}, válido até ${ate}`,
      },
      `Aprovar o orçamento de ${servico ?? "pedido especial"} por ${formatarReais(valor)}, válido até ${ate}. Se a conversa do cliente ainda estiver aberta, ele vai receber: "${aoCliente}"`,
      fila,
    );
  }

  async function prepararRecusa(
    ctx: VezDono,
    e: EntradaRecusa,
    fila?: FilaDaAcao,
  ): Promise<ResultadoPreparo> {
    const motivo = lerTextoOpcional(e.motivo, MOTIVO_CANCELAMENTO_MAX);
    if (motivo === undefined) {
      return { ok: false, motivo: "dado_invalido" };
    }
    const alvo = await orcamentoEsperando(ctx, e.orcamento);
    if (!alvo.ok) {
      return alvo;
    }
    const tom = (await configSecretaria.lerConfigSecretaria(ctx.empresaId)).tom;
    const servico = alvo.o.servico?.nome ?? "pedido especial";
    return guardarAcao(
      ctx,
      "recusar_orcamento",
      { tipo: "recusar_orcamento", orcamentoId: alvo.o.id, motivo, rotulo: servico },
      `Não orçar: ${servico}. Se a conversa do cliente ainda estiver aberta, ele vai receber: "${textoNaoOrcar(tom)}"`,
      fila,
    );
  }

  async function prepararLiberacao(
    ctx: VezDono,
    e: EntradaLiberacao,
    fila?: FilaDaAcao,
  ): Promise<ResultadoPreparo> {
    const r = await resolverCodigo(ctx, e.conversa, "conversa");
    if (!r.ok) {
      return r;
    }
    const c = await naEmpresa(
      ctx,
      async (tx) => {
        const { rows } = await tx.query<{ estado: string; motivo_dono: string | null }>(
          "SELECT estado, motivo_dono FROM public.conversas WHERE empresa_id = $1 AND id = $2",
          [ctx.empresaId, r.alvoId],
        );
        return rows[0] ?? null;
      },
      false,
    );
    if (c === null) {
      return { ok: false, motivo: "alvo_nao_encontrado" };
    }
    if (c.estado !== "precisa_do_dono") {
      return { ok: false, motivo: "conversa_ja_liberada" };
    }
    const motivo = (c.motivo_dono ?? "outro").replaceAll("_", " ");
    return guardarAcao(
      ctx,
      "liberar_conversa",
      { tipo: "liberar_conversa", conversaId: r.alvoId, rotulo: `motivo: ${motivo}` },
      `Liberar a conversa com o cliente (motivo: ${motivo}). A secretária volta a atender.`,
      fila,
    );
  }

  // -------------------------------------------------------------------------------------------
  // A ação da conversa
  // -------------------------------------------------------------------------------------------

  async function acaoDaConversa(ctx: ContextoDono): Promise<AcaoDaConversa | null> {
    if (lerUuid(ctx.conversaDonoId) === null) {
      return null;
    }
    const cifrador = await cifradorDaEmpresa(ctx.empresaId);
    if (cifrador === null) {
      return null;
    }
    const l = await naEmpresa(
      ctx,
      async (tx) => {
        const { rows } = await tx.query<{
          id: string;
          tipo: TipoAcao;
          estado: "aberta" | "executando";
          seq_resumo: number;
          criada_em: Date;
          expira_em: Date;
          venceu: boolean;
          resumo: Buffer;
          dados: Buffer;
        }>(
          `SELECT a.id, a.tipo, a.estado, a.seq_resumo, a.criada_em, a.expira_em,
                  (a.expira_em <= clock_timestamp()) AS venceu, a.resumo, a.dados
             FROM public.acoes_dono a
            WHERE a.empresa_id = $1 AND a.conversa_dono_id = $2 AND a.conta_id = $3
              AND a.estado IN ('aberta', 'executando')
            ORDER BY a.criada_em DESC LIMIT 1`,
          [ctx.empresaId, ctx.conversaDonoId, ctx.contaId],
        );
        return rows[0] ?? null;
      },
      false,
    );
    if (l === null) {
      return null;
    }
    return {
      id: l.id,
      tipo: l.tipo,
      estado: l.estado,
      seqResumo: l.seq_resumo,
      criadaEm: l.criada_em,
      expiraEm: l.expira_em,
      venceu: l.venceu,
      resumo: resumoLegivel(cifrador, l.resumo),
      ...dadosLegiveis(cifrador, l.dados, l.tipo),
    };
  }

  /**
   * A fila da ação (D74) e os itens da mudança, de UMA decifragem dos dados. A fila é `FILA_VAZIA`
   * quando a chave `fila` não existe, os dados não decifram, não são JSON ou a fila não tem a forma
   * certa. Os itens são `null` para ação de agenda ou dado ilegível. Nunca lança por dado ilegível.
   */
  function dadosLegiveis(
    cifrador: CifradorEmpresa,
    valor: Buffer,
    tipo: TipoAcao,
  ): {
    readonly fila: FilaDaAcao;
    readonly itens: readonly ItemMudanca[] | null;
    readonly aceitaSoDestaVez: boolean;
  } {
    const json = decifrarOu(cifrador, "acoes_dono.dados", valor, "");
    let bruto: unknown;
    try {
      bruto = JSON.parse(json);
    } catch {
      return { fila: FILA_VAZIA, itens: null, aceitaSoDestaVez: false };
    }
    if (typeof bruto !== "object" || bruto === null || Array.isArray(bruto)) {
      return { fila: FILA_VAZIA, itens: null, aceitaSoDestaVez: false };
    }
    const fila = lerFila((bruto as Record<string, unknown>).fila) ?? FILA_VAZIA;
    const dados = lerDados(tipo, json);
    const itens = dados !== null && "itens" in dados ? dados.itens : null;
    const aceitaSoDestaVez = dados?.tipo === "guardar_resposta" && dados.enviar;
    return { fila, itens, aceitaSoDestaVez };
  }

  /** O resumo decifrado, ou `null` se não decifra (nunca lança, nunca leva texto de erro). */
  function resumoLegivel(cifrador: CifradorEmpresa, valor: Buffer): string | null {
    try {
      return decifrar(cifrador, "acoes_dono.resumo", valor);
    } catch (erro) {
      if (erro instanceof ErroModoDono && erro.codigo === "dado_ilegivel") {
        return null;
      }
      throw erro;
    }
  }

  /** Muda o estado de uma ação desta conversa. `false` se a condição não valeu (ou o banco recusou). */
  async function mudarEstado(
    ctx: ContextoDono,
    acaoId: string,
    de: EstadoAcao,
    para: EstadoAcao,
    soDepoisDoPrazo = false,
  ): Promise<boolean> {
    const id = lerUuid(acaoId);
    if (id === null) {
      return false;
    }
    return naEmpresa(
      ctx,
      async (tx) => {
        await tx.query("SAVEPOINT mudar_acao");
        try {
          const { rowCount } = await tx.query(
            `UPDATE public.acoes_dono SET estado = $5
              WHERE empresa_id = $1 AND id = $2 AND conversa_dono_id = $3 AND conta_id = $4
                AND estado = $6 AND ($7::boolean = false OR expira_em <= clock_timestamp())`,
            [ctx.empresaId, id, ctx.conversaDonoId, ctx.contaId, para, de, soDepoisDoPrazo],
          );
          return (rowCount ?? 0) > 0;
        } catch (erro) {
          // 23514: o banco recusou a transição (a corrida perdida): nada mudou.
          if (codigoPg(erro) === "23514") {
            await tx.query("ROLLBACK TO SAVEPOINT mudar_acao");
            return false;
          }
          throw erro;
        }
      },
      true,
    );
  }

  const descartarAcao = (ctx: ContextoDono, acaoId: string) =>
    mudarEstado(ctx, acaoId, "aberta", "descartada");
  const vencerAcao = (ctx: ContextoDono, acaoId: string) =>
    mudarEstado(ctx, acaoId, "aberta", "vencida", true);
  const interromperAcao = (ctx: ContextoDono, acaoId: string) =>
    mudarEstado(ctx, acaoId, "executando", "interrompida");

  // -------------------------------------------------------------------------------------------
  // Executar
  // -------------------------------------------------------------------------------------------

  /** O que a função do painel respondeu, em termos fechados. */
  interface Efeito {
    readonly resultado: ResultadoDaAcao;
    readonly alvoId: string | null;
    /** A mensagem ao cliente saiu? Só vale para aprovar e recusar orçamento; o resto é `true`. */
    readonly entregue: boolean;
  }

  const falha = (r: string): Efeito => ({
    resultado: ehResultadoDeFalha(r) ? r : "recusado",
    alvoId: null,
    entregue: false,
  });

  /** A reserva ainda espera o pagamento (o "sim" chegou antes do pagamento, ou a reserva é nova). */
  async function aindaProposto(empresa: EmpresaId, agendamentoId: string): Promise<boolean> {
    const linha = await lerAgendamento(empresa, agendamentoId);
    return linha?.status === "proposto";
  }

  /** Chama a função do painel com a CONTA da conversa como ator. O canal `modo_dono` vai na auditoria. */
  async function chamarPainel(ctx: ContextoDono, d: DadosDaAcao): Promise<Efeito> {
    const empresa = ctx.empresaId;
    const conta = ctx.contaId;
    switch (d.tipo) {
      // Os tipos de mudança vão por `executarMudanca` (uma transação com o estado final): aqui
      // não devem chegar.
      case "mudar_preco":
      case "criar_servico":
      case "mudar_servico":
      case "mudar_horario":
      case "mudar_desconto":
      case "mudar_informacao":
      case "mudar_atendimento":
      case "criar_servicos":
      case "mudar_equipe":
      case "mudar_perguntas":
      case "ligar_secretaria":
      case "guardar_resposta":
      case "mudar_resposta":
        throw new ErroModoDono("erro_interno");
      case "bloquear": {
        const r = await criarBloqueio(empresa, conta, {
          profissionalId: d.profissionalId,
          quando: { tipo: "instantes", inicio: new Date(d.inicio), fim: new Date(d.fim) },
          titulo: d.titulo,
        });
        if (r.ok) {
          return { resultado: "ok", alvoId: r.id, entregue: true };
        }
        return falha(
          r.motivo === "dados_invalidos"
            ? "dado_invalido"
            : r.motivo === "profissional_inexistente"
              ? "nao_encontrado"
              : r.motivo,
        );
      }
      case "desbloquear":
        return (await removerBloqueio(empresa, conta, d.bloqueioId))
          ? { resultado: "ok", alvoId: d.bloqueioId, entregue: true }
          : falha("nao_encontrado");
      case "marcar": {
        const r = await marcar(empresa, conta, {
          profissionalId: d.profissionalId,
          servicoId: d.servicoId,
          inicio: new Date(d.inicio),
          clienteNome: d.clienteNome,
        });
        if (r.ok) {
          return { resultado: "ok", alvoId: r.id, entregue: true };
        }
        return falha(
          r.motivo === "dados_invalidos"
            ? "dado_invalido"
            : r.motivo === "servico_inexistente" || r.motivo === "profissional_inexistente"
              ? "nao_encontrado"
              : r.motivo === "sobre_bloqueio"
                ? "sobre_bloqueio"
                : r.motivo,
        );
      }
      case "remarcar": {
        const r = await remarcar(empresa, conta, {
          agendamentoId: d.agendamentoId,
          novoInicio: new Date(d.novoInicio),
          profissionalId: d.profissionalId,
        });
        if (r.ok) {
          return { resultado: "ok", alvoId: r.id, entregue: true };
        }
        if (r.motivo === "ja_alterado" && (await aindaProposto(empresa, d.agendamentoId))) {
          return falha("aguardando_pagamento");
        }
        return falha(
          r.motivo === "dados_invalidos"
            ? "dado_invalido"
            : r.motivo === "servico_inexistente" || r.motivo === "profissional_inexistente"
              ? "nao_encontrado"
              : r.motivo,
        );
      }
      case "cancelar": {
        const r = await cancelar(empresa, conta, d.agendamentoId, d.motivo, { visto: d.visto });
        if (r === "ok") {
          return { resultado: "ok", alvoId: d.agendamentoId, entregue: true };
        }
        // Pagou depois de a pessoa ver (ou a situação mudou de outra forma): não cancela às cegas.
        if (r === "acabou_de_pagar" || r === "situacao_mudou") {
          return falha("situacao_mudou");
        }
        return falha(r === "dados_invalidos" ? "dado_invalido" : r);
      }
      case "aprovar_orcamento": {
        const r = await orcamentos.aprovarOrcamento(empresa, d.orcamentoId, conta, {
          valorCentavos: d.valorCentavos,
          validadeDias: d.validadeDias,
        });
        return r.ok
          ? { resultado: "ok", alvoId: d.orcamentoId, entregue: r.entregue }
          : falha(r.motivo);
      }
      case "recusar_orcamento": {
        const r = await orcamentos.naoOrcar(empresa, d.orcamentoId, conta, d.motivo);
        return r.ok
          ? { resultado: "ok", alvoId: d.orcamentoId, entregue: r.entregue }
          : falha(r.motivo);
      }
      case "liberar_conversa":
        return (await conversasDaSecretaria.liberarConversa(empresa, d.conversaId, conta))
          ? { resultado: "ok", alvoId: d.conversaId, entregue: true }
          : falha("ja_liberada");
    }
  }

  /** Prepara uma mudança de configuração: a ação e o resumo, sem gravar nada (3.6). */
  async function prepararMudanca(
    ctx: VezDono,
    e: EntradaMudanca,
    fila?: FilaDaAcao,
  ): Promise<ResultadoPreparo> {
    const itens = lerItens(e.itens);
    const rotulo = lerTextoObrigatorio(e.rotulo, 200);
    // O tamanho do resumo (pontos de código e bytes, com o fecho) é conferido em `guardarAcao`.
    const resumo = typeof e.resumo === "string" && e.resumo.trim() !== "" ? e.resumo : null;
    if (
      !(TIPOS_MUDANCA as readonly string[]).includes(e.tipo) ||
      e.tipo === "guardar_resposta" ||
      itens === null ||
      !tipoAceitaItens(e.tipo, itens) ||
      rotulo === null ||
      resumo === null
    ) {
      return { ok: false, motivo: "dado_invalido" };
    }
    // Os avisos do resumo vão nos dados só quando há algum; sem nenhum, o JSON fica como o de antes.
    const avisadas =
      e.cobrancasAvisadas !== undefined && e.cobrancasAvisadas.length > 0
        ? e.cobrancasAvisadas
        : null;
    return guardarAcao(
      ctx,
      e.tipo,
      {
        tipo: e.tipo,
        itens,
        rotulo,
        ...(avisadas !== null ? { cobrancasAvisadas: avisadas } : {}),
      },
      resumo,
      fila,
    );
  }

  /**
   * Prepara a resposta a uma pergunta do cliente: a ação e o resumo, sem gravar nada. Lê a pergunta da
   * empresa SEM trava (quem decide é `executarGuardarResposta`, com a trava). O texto ao cliente é
   * montado aqui, a partir da pergunta original decifrada.
   */
  async function prepararGuardarResposta(
    vez: VezDono,
    e: EntradaGuardarResposta,
    fila?: FilaDaAcao,
  ): Promise<ResultadoPreparo> {
    const perguntaId = lerUuid(e.perguntaId);
    const itens = lerItens(e.itens);
    const rotulo = lerTextoObrigatorio(e.rotulo, 200);
    const resumo = typeof e.resumo === "string" && e.resumo.trim() !== "" ? e.resumo : null;
    if (
      perguntaId === null ||
      typeof e.enviar !== "boolean" ||
      itens === null ||
      !tipoAceitaItens("guardar_resposta", itens) ||
      rotulo === null ||
      resumo === null
    ) {
      return { ok: false, motivo: "dado_invalido" };
    }
    const unico = itens[0];
    if (unico?.alvo !== "resposta") {
      return { ok: false, motivo: "dado_invalido" };
    }
    const depois = unico.depois;
    if (!("pergunta" in depois) || !("texto" in depois)) {
      return { ok: false, motivo: "dado_invalido" };
    }
    const cifrador = await cifradorDaEmpresa(vez.empresaId);
    if (cifrador === null) {
      return { ok: false, motivo: "contexto_invalido" };
    }
    const original = await naEmpresa(
      vez,
      async (tx) => {
        const { rows } = await tx.query<{ estado: string; pergunta: Buffer }>(
          `SELECT estado, pergunta FROM public.perguntas_ao_dono
            WHERE empresa_id = $1 AND id = $2`,
          [vez.empresaId, perguntaId],
        );
        return rows[0] ?? null;
      },
      false,
    );
    if (original === null) {
      return { ok: false, motivo: "alvo_nao_encontrado" };
    }
    if (original.estado !== "esperando") {
      return { ok: false, motivo: "alvo_ja_decidido" };
    }
    let pergunta: string;
    try {
      pergunta = cifrador.decifrar("perguntas_ao_dono.pergunta", original.pergunta);
    } catch {
      return { ok: false, motivo: "dado_invalido" };
    }
    const textoAoCliente = textoParaCliente(pergunta, depois.texto);
    // O dono só confirma o que leu (R17): a pergunta e o texto que serão guardados têm de estar no
    // resumo sempre; com envio, também o texto que vai ao cliente (achado 4 da revisão 1).
    if (!resumo.includes(depois.pergunta) || !resumo.includes(depois.texto)) {
      return { ok: false, motivo: "dado_invalido" };
    }
    if (e.enviar && !resumo.includes(textoAoCliente)) {
      return { ok: false, motivo: "dado_invalido" };
    }
    return guardarAcao(
      vez,
      "guardar_resposta",
      {
        tipo: "guardar_resposta",
        perguntaId,
        textoAoCliente,
        enviar: e.enviar,
        itens,
        rotulo,
      },
      resumo,
      fila,
    );
  }

  /** A configuração da conversa do dono. Só lê: não abre transação de escrita, não trava nada. */
  async function lerConfiguracao(ctx: ContextoDono): Promise<ResultadoConfiguracao> {
    if (!(await contextoValido(ctx))) {
      return { ok: false, motivo: "contexto_invalido" };
    }
    const servicos = await naEmpresa(
      ctx,
      async (tx) => {
        const { rows } = await tx.query<{
          id: string;
          nome: string;
          duracao_min: number;
          preco_centavos: number;
          tipo_preco: TipoPreco;
          ativo: boolean;
          desconto_maximo_pct: number | null;
          perguntas_orcamento: string[];
          cobrar_online: boolean;
        }>(
          `SELECT id, nome, duracao_min, preco_centavos, tipo_preco, ativo, desconto_maximo_pct,
                  perguntas_orcamento, cobrar_online
             FROM public.servicos WHERE empresa_id = $1 ORDER BY lower(nome), id`,
          [ctx.empresaId],
        );
        return rows;
      },
      false,
    );
    const todosOsProfissionais = await listarProfissionais(ctx.empresaId);
    const profissionais = todosOsProfissionais.filter((p) => p.ativo);
    const cs = await registrarCodigos(
      ctx,
      "servico",
      servicos.map((s) => s.id),
    );
    if (!cs.ok) {
      return cs;
    }
    const cp = await registrarCodigos(
      ctx,
      "profissional",
      profissionais.map((p) => p.id),
    );
    if (!cp.ok) {
      return cp;
    }
    const semana = await lerHorarios(ctx.empresaId);
    const empresa = await lerEmpresa(ctx.empresaId);
    const regras = await orcamentos.lerRegras(ctx.empresaId);
    const atendimento = await configSecretaria.lerConfigSecretaria(ctx.empresaId);
    const situacaoDaSecretaria = await secretariaLigar.lerSituacao(ctx.empresaId);
    const porDia = (dia: DiaSemana): readonly Intervalo[] =>
      [...(semana[dia] ?? [])].sort((a, b) =>
        a.inicio < b.inicio ? -1 : a.inicio > b.inicio ? 1 : 0,
      );
    return {
      ok: true,
      configuracao: {
        servicos: servicos.map((s) => ({
          id: s.id,
          codigo: cs.codigos.get(s.id) ?? "",
          nome: s.nome,
          duracaoMin: s.duracao_min,
          precoCentavos: s.preco_centavos,
          tipoPreco: s.tipo_preco,
          ativo: s.ativo,
          descontoMaximoPct: s.desconto_maximo_pct,
          perguntasDoOrcamento: [...s.perguntas_orcamento],
          ...(s.cobrar_online ? { cobrarOnline: true as const } : {}),
        })),
        profissionais: profissionais.map((p) => ({
          id: p.id,
          codigo: cp.codigos.get(p.id) ?? "",
          nome: p.nome,
          servicoIds: [...p.servicoIds],
        })),
        nomesDeProfissionaisInativos: todosOsProfissionais
          .filter((p) => !p.ativo)
          .map((p) => p.nome),
        semana: {
          0: porDia(0),
          1: porDia(1),
          2: porDia(2),
          3: porDia(3),
          4: porDia(4),
          5: porDia(5),
          6: porDia(6),
        },
        regras: {
          descontoMaximoPct: regras.descontoMaximoPct,
          limiteDonoCentavos: regras.limiteDonoCentavos,
        },
        atendimento: {
          nomeAtendente: atendimento.nomeAtendente,
          tom: atendimento.tom,
          informarPrecos: atendimento.informarPrecos,
          informacoesNegocio: atendimento.informacoesNegocio,
        },
        endereco: empresa?.endereco ?? null,
        ligacao: { ligada: situacaoDaSecretaria.ligada, minimo: situacaoDaSecretaria.minimo },
      },
    };
  }

  /** O maior `seq_resumo` das ações confirmadas desta conversa, desta conta e desta empresa (0 se não há). */
  async function seqDaUltimaConfirmada(ctx: ContextoDono): Promise<number> {
    if (lerUuid(ctx.conversaDonoId) === null) {
      return 0;
    }
    const seq = await naEmpresa(
      ctx,
      async (tx) => {
        const { rows } = await tx.query<{ seq: number }>(
          `SELECT COALESCE(MAX(a.seq_resumo), 0)::int AS seq
             FROM public.acoes_dono a
            WHERE a.empresa_id = $1 AND a.conversa_dono_id = $2 AND a.conta_id = $3
              AND a.estado = 'confirmada'`,
          [ctx.empresaId, ctx.conversaDonoId, ctx.contaId],
        );
        return rows[0]?.seq ?? 0;
      },
      false,
    );
    return seq;
  }

  /** Os atendimentos confirmados e futuros nesses dias da semana, no dia local do início. */
  async function atendimentosFuturosNosDias(
    ctx: ContextoDono,
    dias: readonly DiaSemana[],
  ): Promise<ResultadoAtendimentosNaSemana> {
    if (dias.length === 0) {
      return { ok: true, atendimentos: [] };
    }
    if (!(await contextoValido(ctx))) {
      return { ok: false, motivo: "contexto_invalido" };
    }
    const linhas = await naEmpresa(
      ctx,
      async (tx) => {
        const { rows } = await tx.query<{
          dia: number;
          inicio: string;
          fim: string;
          mesmo_dia: boolean;
        }>(
          `SELECT extract(dow FROM lower(a.periodo) AT TIME ZONE e.fuso_horario)::int AS dia,
                  to_char(lower(a.periodo) AT TIME ZONE e.fuso_horario, 'HH24:MI') AS inicio,
                  to_char(upper(a.periodo) AT TIME ZONE e.fuso_horario, 'HH24:MI') AS fim,
                  ((lower(a.periodo) AT TIME ZONE e.fuso_horario)::date
                    = (upper(a.periodo) AT TIME ZONE e.fuso_horario)::date) AS mesmo_dia
             FROM public.agendamentos a
             JOIN public.empresas e ON e.id = a.empresa_id
            WHERE a.empresa_id = $1 AND a.status = 'confirmado'
              AND lower(a.periodo) > clock_timestamp()
              AND extract(dow FROM lower(a.periodo) AT TIME ZONE e.fuso_horario)::int = ANY($2::int[])
            ORDER BY lower(a.periodo), a.id`,
          [ctx.empresaId, dias],
        );
        return rows;
      },
      false,
    );
    return {
      ok: true,
      atendimentos: linhas.map((l) => ({
        dia: l.dia as DiaSemana,
        inicio: l.inicio,
        fim: l.fim,
        mesmoDia: l.mesmo_dia,
      })),
    };
  }

  /** Resultado de execução interrompida (a ação diz "confira no painel"). */
  function resultadoInterrompido(): ResultadoExecucao {
    return {
      ok: true,
      estado: "interrompida",
      resultado: null,
      texto: TEXTO_ACAO_INTERROMPIDA,
      alvoId: null,
    };
  }

  /** `executando` para o estado final, na transação de quem chama (a checagem de uma linha é do chamador). */
  async function gravarEstadoFinal(
    tx: Transacao,
    ctx: ContextoDono,
    acaoId: string,
    estado: "confirmada" | "falhou",
    resultado: ResultadoDaAcao,
    alvoId: string | null,
  ): Promise<void> {
    const { rowCount } = await tx.query(
      `UPDATE public.acoes_dono SET estado = $5, resultado = $6, alvo_id = $7
        WHERE empresa_id = $1 AND id = $2 AND conversa_dono_id = $3 AND conta_id = $4
          AND estado = 'executando'`,
      [ctx.empresaId, acaoId, ctx.conversaDonoId, ctx.contaId, estado, resultado, alvoId],
    );
    if (rowCount !== 1) {
      throw new Error("estado final da ação não gravou");
    }
  }

  /**
   * Depois de uma queda no meio da execução: a ação diz o que aconteceu (o COMMIT pode ter ido e só a
   * resposta se perdeu). `executando` vira `interrompida`; se o COMMIT chegou antes dessa troca, relê
   * uma vez (D16). `null` = não dá para dizer o que foi feito: vale `interrompida`.
   */
  async function releituraDepoisDeQueda(
    ctx: ContextoDono,
    acaoId: string,
  ): Promise<
    | { readonly estado: "confirmada"; readonly alvoId: string }
    | { readonly estado: "falhou"; readonly motivo: ResultadoDeFalha }
    | null
  > {
    const lerAcao = () =>
      naEmpresa(
        ctx,
        (tx) =>
          tx.query<{ estado: string; resultado: string | null; alvo_id: string | null }>(
            `SELECT estado, resultado, alvo_id FROM public.acoes_dono
              WHERE empresa_id = $1 AND id = $2`,
            [ctx.empresaId, acaoId],
          ),
        false,
      ).catch(() => null);
    let linha = (await lerAcao())?.rows[0];
    if (linha === undefined || linha.estado === "executando") {
      const interrompeu = await mudarEstado(ctx, acaoId, "executando", "interrompida");
      if (!interrompeu) {
        // D16: a releitura viu `executando`, mas o COMMIT chegou antes da troca. Relê uma vez e
        // vale o que está no banco.
        linha = (await lerAcao())?.rows[0];
      }
    }
    if (linha?.estado === "confirmada" && linha.alvo_id !== null) {
      return { estado: "confirmada", alvoId: linha.alvo_id };
    }
    if (linha?.estado === "falhou" && ehResultadoDeFalha(linha.resultado)) {
      return { estado: "falhou", motivo: linha.resultado };
    }
    return null;
  }

  /** Se a resposta gravou e se a mensagem saiu, lido da pergunta. `null` se não dá para ler. */
  async function decisaoDaPergunta(
    ctx: ContextoDono,
    perguntaId: string,
  ): Promise<{ readonly guardou: boolean; readonly entregue: boolean } | null> {
    return naEmpresa(
      ctx,
      async (tx) => {
        const { rows } = await tx.query<{ guardou: boolean | null; entregue_seq: number | null }>(
          `SELECT guardou, entregue_seq FROM public.perguntas_ao_dono
            WHERE empresa_id = $1 AND id = $2`,
          [ctx.empresaId, perguntaId],
        );
        const linha = rows[0];
        if (linha === undefined || linha.guardou === null) {
          return null;
        }
        return { guardou: linha.guardou, entregue: linha.entregue_seq !== null };
      },
      false,
    ).catch(() => null);
  }

  /**
   * "Só desta vez" recusada sem consumir: a ação está `aberta` e não é uma resposta com envio (outro
   * tipo, dados que não decifram ou não têm a forma, ou `enviar` falso). Ação que não está aberta
   * segue o caminho de sempre (`nao_esta_aberta`, `vencida`, `nao_encontrada`).
   */
  async function opcaoRecusada(
    ctx: ContextoDono,
    acaoId: string,
    cifrador: CifradorEmpresa,
  ): Promise<boolean> {
    const linha = await naEmpresa(
      ctx,
      async (tx) => {
        const { rows } = await tx.query<{ estado: EstadoAcao; tipo: TipoAcao; dados: Buffer }>(
          `SELECT estado, tipo, dados FROM public.acoes_dono
            WHERE empresa_id = $1 AND id = $2 AND conversa_dono_id = $3 AND conta_id = $4`,
          [ctx.empresaId, acaoId, ctx.conversaDonoId, ctx.contaId],
        );
        return rows[0] ?? null;
      },
      false,
    );
    if (linha === null || linha.estado !== "aberta") {
      return false;
    }
    if (linha.tipo !== "guardar_resposta") {
      return true;
    }
    const json = decifrarOu(cifrador, "acoes_dono.dados", linha.dados, "");
    const dados = lerDados(linha.tipo, json);
    return dados === null || dados.tipo !== "guardar_resposta" || !dados.enviar;
  }

  /**
   * `guardar_resposta`: uma transação só. Trava a empresa (7306), grava a resposta pela mesma rotina
   * do painel (`mudancas.aplicar`, com resumo PRÓPRIO, sem o da conversa, por LGPD), decide a pergunta
   * (`decidirPergunta`) e termina a ação `confirmada`. Qualquer recusa desfaz até o SAVEPOINT e termina
   * a ação `falhou` na mesma transação. Em "só desta vez" não há mudança: o alvo é a pergunta.
   */
  async function executarGuardarResposta(
    ctx: ContextoDono,
    acaoId: string,
    cifrador: CifradorEmpresa,
    textos: { readonly dados: string; readonly resumo: string } | null,
    opcao: "so_desta_vez" | undefined,
  ): Promise<ResultadoExecucao> {
    const dados = textos === null ? null : lerDados("guardar_resposta", textos.dados);
    const item = dados?.tipo === "guardar_resposta" ? itemDaResposta(dados.itens) : null;
    if (
      dados === null ||
      dados.tipo !== "guardar_resposta" ||
      item === null ||
      (opcao !== undefined && !dados.enviar)
    ) {
      await finalizar(ctx, acaoId, "falhou", "dado_invalido", null);
      return {
        ok: true,
        estado: "falhou",
        resultado: "dado_invalido",
        texto: textoDaFalha("dado_invalido", "guardar_resposta"),
        alvoId: null,
      };
    }
    const depois = item.depois as TextoDaResposta;
    const resumoDoHistorico =
      item.antes === null
        ? `Guardei a resposta para "${depois.pergunta}": ${depois.texto}`
        : `Troquei a resposta para "${depois.pergunta}": ${depois.texto}`;
    const mudancas = criarMudancasConfig({ comEmpresa });
    type Final =
      | {
          readonly estado: "confirmada";
          readonly alvoId: string;
          readonly guardou: boolean;
          readonly entregue: boolean;
        }
      | { readonly estado: "falhou"; readonly motivo: ResultadoDeFalha };
    let final: Final;
    try {
      final = await naEmpresa(
        ctx,
        async (tx): Promise<Final> => {
          await travarMudancasDaEmpresa(tx, ctx.empresaId);
          await tx.query("SAVEPOINT resposta");
          const recusar = async (motivo: ResultadoDeFalha): Promise<Final> => {
            await tx.query("ROLLBACK TO SAVEPOINT resposta");
            await gravarEstadoFinal(tx, ctx, acaoId, "falhou", motivo, null);
            return { estado: "falhou", motivo };
          };
          let alvoId = dados.perguntaId;
          if (opcao === undefined) {
            const r = await mudancas.aplicar(tx, {
              empresaId: ctx.empresaId,
              contaId: ctx.contaId,
              acaoId,
              tipo: "guardar_resposta",
              itens: dados.itens,
              resumo: resumoDoHistorico,
            });
            if (!r.ok) {
              return recusar(r.motivo);
            }
            alvoId = r.mudancaId;
          }
          const decidida = await decidirPergunta(tx, {
            empresaId: ctx.empresaId,
            cifrador,
            perguntaId: dados.perguntaId,
            textoAoCliente: dados.textoAoCliente,
            respostaId: opcao === undefined ? item.id : null,
            enviar: dados.enviar,
            conta: ctx.contaId,
          });
          if (!decidida.ok) {
            return recusar(decidida.motivo);
          }
          await gravarEstadoFinal(tx, ctx, acaoId, "confirmada", "ok", alvoId);
          return {
            estado: "confirmada",
            alvoId,
            guardou: opcao === undefined,
            entregue: decidida.entregue,
          };
        },
        true,
      );
    } catch {
      // A transação caiu: a ação diz o que aconteceu (D16). Confirmada: a pergunta diz se a resposta
      // ficou guardada e se a mensagem saiu; se essa leitura falha, vale `interrompida`.
      const lido = await releituraDepoisDeQueda(ctx, acaoId);
      if (lido === null) {
        return resultadoInterrompido();
      }
      if (lido.estado === "falhou") {
        final = lido;
      } else {
        const pergunta = await decisaoDaPergunta(ctx, dados.perguntaId);
        if (pergunta === null || (!pergunta.guardou && !pergunta.entregue)) {
          return resultadoInterrompido();
        }
        final = { estado: "confirmada", alvoId: lido.alvoId, ...pergunta };
      }
    }
    if (final.estado === "confirmada") {
      return {
        ok: true,
        estado: "confirmada",
        resultado: "ok",
        texto: textoDaRespostaDoDono({ guardou: final.guardou, entregue: final.entregue }),
        alvoId: final.alvoId,
      };
    }
    return {
      ok: true,
      estado: "falhou",
      resultado: final.motivo,
      texto: textoDaFalha(final.motivo, "guardar_resposta"),
      alvoId: null,
    };
  }

  /**
   * Executa um dos tipos de mudança (3.6, rulings D2 e D10): uma transação só leva a mudança e
   * o estado final da ação. Se a transação cai, relê a ação: `confirmada` e `falhou` valem como
   * estão gravados; `executando` vira `interrompida` (nada gravado).
   */
  async function executarMudanca(
    ctx: ContextoDono,
    acaoId: string,
    tipo: TipoMudanca,
    textos: { readonly dados: string; readonly resumo: string } | null,
  ): Promise<ResultadoExecucao> {
    const dados = textos === null ? null : lerDados(tipo, textos.dados);
    if (textos === null || dados === null || !("itens" in dados)) {
      await finalizar(ctx, acaoId, "falhou", "dado_invalido", null);
      return {
        ok: true,
        estado: "falhou",
        resultado: "dado_invalido",
        texto: textoDaFalha("dado_invalido", tipo),
        alvoId: null,
      };
    }
    // O resumo gravado na mudança é o da ação sem o fecho.
    const resumo = textos.resumo.endsWith(` ${FECHO_DO_RESUMO}`)
      ? textos.resumo.slice(0, -(FECHO_DO_RESUMO.length + 1))
      : textos.resumo;
    const mudancas = criarMudancasConfig({ comEmpresa });
    type Final =
      | { readonly estado: "confirmada"; readonly alvoId: string }
      | { readonly estado: "falhou"; readonly motivo: ResultadoDeFalha };
    let final: Final;
    try {
      final = await naEmpresa(
        ctx,
        async (tx): Promise<Final> => {
          const r = await mudancas.aplicar(tx, {
            empresaId: ctx.empresaId,
            contaId: ctx.contaId,
            acaoId,
            tipo,
            itens: dados.itens,
            resumo,
            // Ação de antes desta versão não tem a chave: conta como nada avisado (falha fechada).
            cobrancasAvisadas:
              ("cobrancasAvisadas" in dados ? dados.cobrancasAvisadas : undefined) ?? [],
          });
          const f: Final = r.ok
            ? { estado: "confirmada", alvoId: r.mudancaId }
            : { estado: "falhou", motivo: r.motivo };
          const { rowCount } = await tx.query(
            `UPDATE public.acoes_dono SET estado = $5, resultado = $6, alvo_id = $7
              WHERE empresa_id = $1 AND id = $2 AND conversa_dono_id = $3 AND conta_id = $4
                AND estado = 'executando'`,
            [
              ctx.empresaId,
              acaoId,
              ctx.conversaDonoId,
              ctx.contaId,
              f.estado,
              f.estado === "confirmada" ? "ok" : f.motivo,
              f.estado === "confirmada" ? f.alvoId : null,
            ],
          );
          if (rowCount !== 1) {
            throw new Error("estado final da ação não gravou");
          }
          return f;
        },
        true,
      );
    } catch {
      const lido = await releituraDepoisDeQueda(ctx, acaoId);
      if (lido === null) {
        return resultadoInterrompido();
      }
      final = lido;
    }
    if (final.estado === "confirmada") {
      return {
        ok: true,
        estado: "confirmada",
        resultado: "ok",
        texto: textoDoSucesso(tipo, dados.rotulo),
        alvoId: final.alvoId,
      };
    }
    return {
      ok: true,
      estado: "falhou",
      resultado: final.motivo,
      texto: textoDaFalha(final.motivo, tipo),
      alvoId: null,
    };
  }

  async function executarAcao(
    ctx: ContextoDono,
    acaoIdBruto: string,
    opcao?: "so_desta_vez",
  ): Promise<ResultadoExecucao> {
    if (opcao !== undefined && opcao !== "so_desta_vez") {
      return { ok: false, motivo: "opcao_invalida" };
    }
    const acaoId = lerUuid(acaoIdBruto);
    if (acaoId === null || lerUuid(ctx.conversaDonoId) === null) {
      return { ok: false, motivo: "nao_encontrada" };
    }
    const cifrador = await cifradorDaEmpresa(ctx.empresaId);
    if (cifrador === null) {
      return { ok: false, motivo: "nao_encontrada" };
    }
    // "Só desta vez" só vale para uma resposta com envio: a ação aberta que não é isso fica aberta.
    if (opcao !== undefined && (await opcaoRecusada(ctx, acaoId, cifrador))) {
      return { ok: false, motivo: "opcao_invalida" };
    }
    // 1. Consome o "sim": `aberta` para `executando`, uma vez só, antes do prazo (relógio do banco).
    const consumida = await naEmpresa(
      ctx,
      async (tx) => {
        await tx.query("SAVEPOINT consumir_acao");
        try {
          const { rows } = await tx.query<{ tipo: TipoAcao; dados: Buffer; resumo: Buffer }>(
            `UPDATE public.acoes_dono SET estado = 'executando'
              WHERE empresa_id = $1 AND id = $2 AND conversa_dono_id = $3 AND conta_id = $4
                AND estado = 'aberta' AND expira_em > clock_timestamp()
          RETURNING tipo, dados, resumo`,
            [ctx.empresaId, acaoId, ctx.conversaDonoId, ctx.contaId],
          );
          const l = rows[0];
          if (l !== undefined) {
            return { ok: true, tipo: l.tipo, dados: l.dados, resumo: l.resumo } as const;
          }
        } catch (erro) {
          // 23514: o banco recusou (venceu entre a conferência e a gravação): trata abaixo.
          if (codigoPg(erro) !== "23514") {
            throw erro;
          }
          await tx.query("ROLLBACK TO SAVEPOINT consumir_acao");
        }
        const { rows } = await tx.query<{ estado: EstadoAcao; venceu: boolean }>(
          `SELECT estado, (expira_em <= clock_timestamp()) AS venceu FROM public.acoes_dono
            WHERE empresa_id = $1 AND id = $2 AND conversa_dono_id = $3 AND conta_id = $4`,
          [ctx.empresaId, acaoId, ctx.conversaDonoId, ctx.contaId],
        );
        const l = rows[0];
        if (l === undefined) {
          return { ok: false, motivo: "nao_encontrada" } as const;
        }
        if (l.estado === "aberta" && l.venceu) {
          await tx.query(
            `UPDATE public.acoes_dono SET estado = 'vencida'
              WHERE empresa_id = $1 AND id = $2 AND estado = 'aberta'`,
            [ctx.empresaId, acaoId],
          );
          return { ok: false, motivo: "vencida" } as const;
        }
        return { ok: false, motivo: "nao_esta_aberta" } as const;
      },
      true,
    );
    if (!consumida.ok) {
      return consumida;
    }
    if (ehTipoMudanca(consumida.tipo)) {
      // Os tipos de mudança: o texto é decifrado aqui; quem não decifra vale como dado ilegível.
      let textos: { dados: string; resumo: string } | null = null;
      try {
        textos = {
          dados: decifrar(cifrador, "acoes_dono.dados", consumida.dados),
          resumo: decifrar(cifrador, "acoes_dono.resumo", consumida.resumo),
        };
      } catch (erro) {
        if (!(erro instanceof ErroModoDono) || erro.codigo !== "dado_ilegivel") {
          throw erro;
        }
      }
      // A resposta guardada tem caminho próprio (com a pergunta e o envio); nunca `executarMudanca`.
      if (consumida.tipo === "guardar_resposta") {
        return executarGuardarResposta(ctx, acaoId, cifrador, textos, opcao);
      }
      return executarMudanca(ctx, acaoId, consumida.tipo, textos);
    }
    // 2. Chama a função do painel (conta como ator, canal `modo_dono` na auditoria).
    // Dados que não decifram valem como dados inválidos: nada foi chamado, então nada foi gravado.
    let json: string | null = null;
    try {
      json = decifrar(cifrador, "acoes_dono.dados", consumida.dados);
    } catch (erro) {
      if (!(erro instanceof ErroModoDono) || erro.codigo !== "dado_ilegivel") {
        throw erro;
      }
    }
    const dados = json === null ? null : lerDados(consumida.tipo, json);
    const interrompida = async (): Promise<ResultadoExecucao> => {
      await mudarEstado(ctx, acaoId, "executando", "interrompida");
      return {
        ok: true,
        estado: "interrompida",
        resultado: null,
        texto: TEXTO_ACAO_INTERROMPIDA,
        alvoId: null,
      };
    };
    if (dados === null) {
      // Os dados guardados não valem mais: nada foi chamado, então nada foi gravado.
      await finalizar(ctx, acaoId, "falhou", "dado_invalido", null);
      return {
        ok: true,
        estado: "falhou",
        resultado: "dado_invalido",
        texto: textoDaFalha("dado_invalido"),
        alvoId: null,
      };
    }
    let efeito: Efeito;
    try {
      efeito = await comCanalDeAuditoria("modo_dono", () => chamarPainel(ctx, dados));
    } catch {
      // Ninguém sabe se gravou: a ação fica `interrompida` e o dono confere no painel.
      return interrompida();
    }
    // 3. Grava o resultado.
    if (efeito.resultado === "ok") {
      await finalizar(ctx, acaoId, "confirmada", "ok", efeito.alvoId);
      return {
        ok: true,
        estado: "confirmada",
        resultado: "ok",
        texto: textoDoSucesso(dados.tipo, dados.rotulo, efeito.entregue),
        alvoId: efeito.alvoId,
      };
    }
    await finalizar(ctx, acaoId, "falhou", efeito.resultado, null);
    return {
      ok: true,
      estado: "falhou",
      resultado: efeito.resultado,
      texto: textoDaFalha(efeito.resultado),
      alvoId: null,
    };
  }

  /** `executando` para o estado final, com o resultado fechado e o alvo. */
  async function finalizar(
    ctx: ContextoDono,
    acaoId: string,
    estado: "confirmada" | "falhou",
    resultado: ResultadoDaAcao,
    alvoId: string | null,
  ): Promise<void> {
    await naEmpresa(
      ctx,
      async (tx) => {
        await tx.query(
          `UPDATE public.acoes_dono SET estado = $5, resultado = $6, alvo_id = $7
            WHERE empresa_id = $1 AND id = $2 AND conversa_dono_id = $3 AND conta_id = $4
              AND estado = 'executando'`,
          [ctx.empresaId, acaoId, ctx.conversaDonoId, ctx.contaId, estado, resultado, alvoId],
        );
      },
      true,
    );
  }

  return {
    registrarCodigos,
    resolverCodigo,
    verAgenda,
    verHorariosLivres,
    verServicosEEquipe,
    verPendencias,
    resumoDoDia,
    verRespostas,
    lerPerguntaDoCodigo,
    lerRespostaDoCodigo,
    prepararBloqueio,
    prepararDesbloqueio,
    prepararMarcacao,
    prepararRemarcacao,
    prepararCancelamento,
    prepararAprovacao,
    prepararRecusa,
    prepararLiberacao,
    prepararMudanca,
    prepararGuardarResposta,
    lerConfiguracao,
    seqDaUltimaConfirmada,
    atendimentosFuturosNosDias,
    acaoDaConversa,
    descartarAcao,
    vencerAcao,
    interromperAcao,
    executarAcao,
  };
}

/** Os tipos de ação que existem (para quem monta ferramentas e testes). */
export const TIPOS_DE_ACAO_DO_DONO: readonly TipoAcao[] = TIPOS_ACAO;

/** O resultado fechado é um dos conhecidos? */
export type { ResultadoDeFalha };

const padrao = (): ModoDonoAcoes =>
  criarModoDonoAcoes({ comEmpresa: comEmpresaPadrao, cofre: obterCofre() });

export const registrarCodigos: ModoDonoAcoes["registrarCodigos"] = (ctx, tipo, ids) =>
  padrao().registrarCodigos(ctx, tipo, ids);
export const resolverCodigo: ModoDonoAcoes["resolverCodigo"] = (ctx, codigo, tipo) =>
  padrao().resolverCodigo(ctx, codigo, tipo);
export const verAgenda: ModoDonoAcoes["verAgenda"] = (ctx, dia, profissional) =>
  padrao().verAgenda(ctx, dia, profissional);
export const verHorariosLivres: ModoDonoAcoes["verHorariosLivres"] = (
  ctx,
  dia,
  profissional,
  servico,
) => padrao().verHorariosLivres(ctx, dia, profissional, servico);
export const verServicosEEquipe: ModoDonoAcoes["verServicosEEquipe"] = (ctx) =>
  padrao().verServicosEEquipe(ctx);
export const verPendencias: ModoDonoAcoes["verPendencias"] = (ctx) => padrao().verPendencias(ctx);
export const verRespostas: ModoDonoAcoes["verRespostas"] = (ctx) => padrao().verRespostas(ctx);
export const lerPerguntaDoCodigo: ModoDonoAcoes["lerPerguntaDoCodigo"] = (ctx, codigo) =>
  padrao().lerPerguntaDoCodigo(ctx, codigo);
export const lerRespostaDoCodigo: ModoDonoAcoes["lerRespostaDoCodigo"] = (ctx, codigo) =>
  padrao().lerRespostaDoCodigo(ctx, codigo);
export const resumoDoDia: ModoDonoAcoes["resumoDoDia"] = (ctx, dia) =>
  padrao().resumoDoDia(ctx, dia);
export const prepararBloqueio: ModoDonoAcoes["prepararBloqueio"] = (ctx, e, fila) =>
  padrao().prepararBloqueio(ctx, e, fila);
export const prepararDesbloqueio: ModoDonoAcoes["prepararDesbloqueio"] = (ctx, e, fila) =>
  padrao().prepararDesbloqueio(ctx, e, fila);
export const prepararMarcacao: ModoDonoAcoes["prepararMarcacao"] = (ctx, e, fila) =>
  padrao().prepararMarcacao(ctx, e, fila);
export const prepararRemarcacao: ModoDonoAcoes["prepararRemarcacao"] = (ctx, e, fila) =>
  padrao().prepararRemarcacao(ctx, e, fila);
export const prepararCancelamento: ModoDonoAcoes["prepararCancelamento"] = (ctx, e, fila) =>
  padrao().prepararCancelamento(ctx, e, fila);
export const prepararAprovacao: ModoDonoAcoes["prepararAprovacao"] = (ctx, e, fila) =>
  padrao().prepararAprovacao(ctx, e, fila);
export const prepararRecusa: ModoDonoAcoes["prepararRecusa"] = (ctx, e, fila) =>
  padrao().prepararRecusa(ctx, e, fila);
export const prepararLiberacao: ModoDonoAcoes["prepararLiberacao"] = (ctx, e, fila) =>
  padrao().prepararLiberacao(ctx, e, fila);
export const prepararMudanca: ModoDonoAcoes["prepararMudanca"] = (ctx, e, fila) =>
  padrao().prepararMudanca(ctx, e, fila);
export const prepararGuardarResposta: ModoDonoAcoes["prepararGuardarResposta"] = (ctx, e, fila) =>
  padrao().prepararGuardarResposta(ctx, e, fila);
export const lerConfiguracao: ModoDonoAcoes["lerConfiguracao"] = (ctx) =>
  padrao().lerConfiguracao(ctx);
export const seqDaUltimaConfirmada: ModoDonoAcoes["seqDaUltimaConfirmada"] = (ctx) =>
  padrao().seqDaUltimaConfirmada(ctx);
export const atendimentosFuturosNosDias: ModoDonoAcoes["atendimentosFuturosNosDias"] = (
  ctx,
  dias,
) => padrao().atendimentosFuturosNosDias(ctx, dias);
export const acaoDaConversa: ModoDonoAcoes["acaoDaConversa"] = (ctx) =>
  padrao().acaoDaConversa(ctx);
export const descartarAcao: ModoDonoAcoes["descartarAcao"] = (ctx, id) =>
  padrao().descartarAcao(ctx, id);
export const vencerAcao: ModoDonoAcoes["vencerAcao"] = (ctx, id) => padrao().vencerAcao(ctx, id);
export const interromperAcao: ModoDonoAcoes["interromperAcao"] = (ctx, id) =>
  padrao().interromperAcao(ctx, id);
export const executarAcao: ModoDonoAcoes["executarAcao"] = (ctx, id, opcao) =>
  padrao().executarAcao(ctx, id, opcao);
