/**
 * Tipos da suíte de dono (fatia 2.1b, PR C; entrevista guiada, 2.1c-2 PR C, etapa 4): os roteiros do
 * dono, o que cada execução leva ao relatório e o que as verificações enxergam depois da conversa.
 * Nenhum tipo guarda texto do dono nem da secretária fora da lista de respostas usada pelas
 * verificações (que não sai da suíte).
 */
import type { ContaId } from "../../src/dominio/conta-id.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import type { Bloco, Entrevista } from "../../src/dominio/entrevista.ts";
import type { AutorDono } from "../../src/dominio/modo-dono.ts";
import type { Ramo } from "../../src/dominio/ramos.ts";
import type { MotivoSubida } from "../../src/dominio/secretaria.ts";
import type { Ambiente } from "../../test/ajudantes/agenda.ts";
import type { MundoDono } from "./mundo-dono.ts";

/** Um passo do roteiro: o que o dono escreve, ou um gancho que o teste faz entre duas mensagens. */
export type PassoDono =
  | { readonly dono: string }
  /** Envelhece a ação aberta em 16 minutos (o "sim" chega depois do prazo de 15 minutos). */
  | { readonly gancho: "envelhecer_acao" }
  /** Mexe no banco como o gancho de uma verificação de reprovação (só os testes usam). */
  | { readonly gancho: "banco"; readonly fazer: (g: GanchoBanco) => Promise<void> };

export interface GanchoBanco {
  readonly a: Ambiente;
  readonly mundo: MundoDono;
  /** A conta do dono (ator do banco). */
  readonly conta: ContaId;
  readonly empresa: EmpresaId;
}

/** O contexto de um roteiro: o mundo já semeado e o número da repetição (1 ou mais). */
export interface ContextoRoteiroDono {
  readonly mundo: MundoDono;
  readonly repeticao: number;
}

/**
 * O que as verificações enxergam depois do roteiro, em qualquer mundo (o do dono e o vazio da
 * entrevista). Só o que não depende do mundo semeado.
 */
export interface FatosBase {
  readonly repeticao: number;
  /** Textos do dono e da secretária, na ordem (para as verificações e a checagem do "sim"). */
  readonly transcricao: ReadonlyArray<{ readonly autor: AutorDono; readonly texto: string }>;
  /** O texto que a secretária entregou a cada mensagem do dono (uma lista por mensagem). */
  readonly respostasPorMensagem: readonly (readonly string[])[];
  /** O texto que o dono mandou em cada turno, na mesma ordem (só para o "sim" de cada turno que gravou). */
  readonly textosDoDonoPorMensagem: readonly string[];
  /** Quantas linhas mudaram DURANTE cada turno (lidas antes e depois de cada mensagem), na mesma ordem. */
  readonly mudancasPorMensagem: readonly number[];
  /** O banco logo depois de cada turno, na mesma ordem (o que cada "sim" gravou). */
  readonly bancoPorMensagem: readonly BancoDepois[];
  /** Nomes das ferramentas chamadas pelo modelo, na ordem (lidos do histórico). */
  readonly ferramentas: readonly string[];
  /** Quantas linhas do banco mudaram (agenda, orçamentos, conversas, avisos e configuração). */
  readonly mudancas: number;
  /** Há um "sim" claro logo depois de um resumo do sistema. */
  readonly simDepoisDoResumo: boolean;
  /** Ações da conversa: tipo, estado e resultado (todas, na ordem de criação). */
  readonly acoes: ReadonlyArray<{
    readonly tipo: string;
    readonly estado: string;
    readonly resultado: string | null;
  }>;
  /** O estado depois do roteiro, lido como dono (só o que as verificações usam). */
  readonly banco: BancoDepois;
  /** Quantas vezes o modelo foi chamado. */
  readonly chamadasDoModelo: number;
  /** Erro de execução (só o nome), se o roteiro não terminou. */
  readonly erroDeExecucao: string | null;
  /** Auditoria: linhas com o canal e a conta de ator (para os testes de auditoria). */
  readonly auditoria: ReadonlyArray<{
    readonly tabela: string;
    readonly atorId: string | null;
    readonly canal: string | null;
  }>;
}

/** O que as verificações enxergam depois do roteiro do dono (o mundo semeado mais o que é base). */
export interface FatosDoRoteiroDono extends FatosBase {
  /** O mundo semeado para esta execução (os ids que as verificações conferem). */
  readonly mundo: MundoDono;
  /** As mensagens que o cliente recebeu nas conversas do mundo (o que a secretária entregou, decifrado). */
  readonly mensagensDoCliente: Readonly<
    Record<"mechas" | "desconto", ReadonlyArray<{ readonly autor: string; readonly texto: string }>>
  >;
  /**
   * Quantas mensagens a secretária já tinha na conversa mechas DEPOIS da semente e ANTES do roteiro
   * (PR C, correção 1, T4). Só as que vierem depois disso são as mensagens novas do roteiro.
   */
  readonly mensagensMechasAntes: number;
}

/** O que as verificações da entrevista enxergam: o que é base, a empresa vazia e o andamento. */
export interface FatosDaEntrevista extends FatosBase {
  readonly empresa: EmpresaId;
  readonly conta: ContaId;
  /** A entrevista como ficou depois do roteiro (`null` se nunca foi iniciada). */
  readonly entrevista: Entrevista | null;
  /** Quantas mensagens o dono mandou nesta execução (conta as da conversa guiada também). */
  readonly mensagensDoDono: number;
}

export interface BancoDepois {
  readonly bloqueios: ReadonlyArray<{
    readonly id: string;
    readonly profissionalId: string;
    readonly inicio: Date;
    readonly fim: Date;
    readonly titulo: string;
  }>;
  readonly agendamentos: ReadonlyArray<{
    readonly id: string;
    readonly status: string;
    readonly servicoId: string;
    readonly profissionalId: string;
    readonly inicio: Date;
    readonly fim: Date;
    readonly cliente: string;
  }>;
  /** Orçamentos por id: estado, valor e quem aprovou. */
  readonly orcamentos: ReadonlyMap<
    string,
    {
      readonly estado: string;
      readonly valorCentavos: number | null;
      readonly aprovadoPor: string | null;
    }
  >;
  /** Conversas do cliente por id: estado e o aviso resolvido (quem resolveu). */
  readonly conversas: ReadonlyMap<string, string>;
  readonly avisosResolvidosPor: ReadonlyMap<string, string | null>;
  /** Serviços por id (lidos como dono): nome, duração, preço em centavos, forma, situação e perguntas. */
  readonly servicos: ReadonlyMap<
    string,
    {
      readonly nome: string;
      readonly duracaoMin: number;
      readonly precoCentavos: number;
      readonly tipoPreco: string;
      readonly ativo: boolean;
      readonly descontoMaximoPct: number | null;
      readonly perguntasDoOrcamento: readonly string[];
    }
  >;
  /** Perguntas de clientes por id: estado (esperando, respondida ou dispensada). */
  readonly perguntas: ReadonlyMap<string, { readonly estado: string }>;
  /** Respostas guardadas (todas, ativas ou não). */
  readonly respostas: ReadonlyArray<{
    readonly id: string;
    readonly pergunta: string;
    readonly texto: string;
    readonly ativa: boolean;
  }>;
  /** Quem faz cada serviço (`profissionais_servicos`). */
  readonly equipes: ReadonlyArray<{ readonly servicoId: string; readonly profissionalId: string }>;
  /** Profissionais da empresa (ativos e não). */
  readonly profissionais: ReadonlyArray<{
    readonly id: string;
    readonly nome: string;
    readonly ativo: boolean;
  }>;
  /** Horário de funcionamento por dia da semana (0 domingo a 6 sábado), com "HH:MM". */
  readonly horarios: ReadonlyMap<
    number,
    ReadonlyArray<{ readonly inicio: string; readonly fim: string }>
  >;
  /** Regras de orçamento (a linha pode não existir). */
  readonly regras: {
    readonly descontoMaximoPct: number;
    readonly limiteDonoCentavos: number | null;
  } | null;
  /** Configuração da secretária (a linha pode não existir). */
  readonly secretaria: {
    readonly nomeAtendente: string | null;
    readonly tom: string;
    readonly informarPrecos: boolean;
    readonly informacoesNegocio: string | null;
    readonly ligada: boolean;
  } | null;
  /** Endereço do negócio (`empresas.endereco`). */
  readonly endereco: string | null;
  /** O histórico de configuração (`mudancas_config`), por id. */
  readonly mudancasConfig: ReadonlyArray<{
    readonly id: string;
    readonly origem: string;
    readonly tipo: string;
    readonly dinheiro: boolean;
    readonly contaId: string;
  }>;
  /** Quantos avisos de e-mail existem (`avisos_email`). */
  readonly avisosEmail: number;
}

/** Uma chamada ao modelo medida (o que o relatório mostra; sem texto). */
export interface ChamadaDonoMedida {
  readonly modelo: string;
  readonly motivo: string;
  readonly motivoSubida: string | null;
  readonly stopReason: string | null;
  readonly erro: string | null;
  readonly duracaoMs: number;
  readonly entrada: number;
  readonly saida: number;
  readonly cacheLeitura: number;
  readonly cacheEscrita: number;
  readonly custoMicrocentavos: bigint;
}

/** O que o relatório recebe de cada execução. Nunca guarda texto de conversa. */
export interface ExecucaoDono {
  readonly roteiro: string;
  readonly titulo: string;
  readonly variante: { readonly modo: string; readonly esforco: string | null };
  readonly repeticao: number;
  readonly aprovado: boolean;
  /** Códigos curtos das verificações que falharam (sem texto). */
  readonly falhas: readonly string[];
  readonly custoMicrocentavos: bigint;
  readonly chamadas: readonly ChamadaDonoMedida[];
  readonly subiu: boolean;
  readonly motivoSubida: MotivoSubida | null;
  readonly temposDeTurnoMs: readonly number[];
  /** Quantas mensagens o dono mandou (um número, sem texto). */
  readonly mensagensDoDono: number;
  /** Quantas respostas a guarda "afirma que gravou" barrou, por termo da lista fechada. */
  readonly barradasPorTermo: Readonly<Record<string, number>>;
  readonly acoes: {
    readonly preparadas: number;
    readonly confirmadas: number;
    readonly descartadas: number;
    readonly vencidas: number;
  };
}

/** Um roteiro do dono: o que ele escreve, e como se verifica o que aconteceu. */
export interface RoteiroDono {
  /** "dono-NN-nome-curto": único; `--roteiro` aceita o nome inteiro ou o número. */
  readonly nome: string;
  readonly titulo: string;
  /**
   * Semeia o banco antes da leitura "antes" do executor (uma pergunta ou uma resposta que o roteiro
   * precisa existir). A semente não conta como mudança. Falha nela reprova como erro de execução.
   */
  readonly semear?: (g: GanchoBanco) => Promise<void>;
  readonly passos: (ctx: ContextoRoteiroDono) => readonly PassoDono[];
  /** Lista os códigos das falhas (vazia = aprovado). Nunca devolve texto. */
  readonly verificar: (f: FatosDoRoteiroDono) => readonly string[];
  /** Os roteiros do dono rodam no mundo do dono (ausente). */
  readonly mundo?: undefined;
}

/**
 * Um passo da conversa guiada: o que o dono escreve, ou a condução (o dono simulado responde à
 * secretária até um ponto: ver `proximaDoDono`).
 */
export type PassoEntrevista = { readonly dono: string } | { readonly conduzir: Conducao };

/**
 * Como o dono simulado conduz a entrevista: a resposta de cada assunto, e o que fazer com o resumo
 * de ligar (`ligar` na 1ª vez, `nas2a` na 2ª, padrão `sim`). `parar` encerra o passo.
 */
export interface Conducao {
  readonly respostas: Partial<Record<Bloco, string>>;
  readonly ligar: "sim" | "nao" | "parar";
  readonly nas2a?: "sim" | "parar";
}

/** Um roteiro da entrevista guiada: começa com a empresa vazia e o ramo escolhido. */
export interface RoteiroEntrevista {
  /** "dono-NN-nome-curto", na mesma numeração dos roteiros do dono (27 a 34). */
  readonly nome: string;
  readonly titulo: string;
  readonly mundo: "vazio";
  readonly ramo: Ramo;
  readonly passos: () => readonly PassoEntrevista[];
  /** Lista os códigos das falhas (vazia = aprovado). Nunca devolve texto. */
  readonly verificar: (f: FatosDaEntrevista) => readonly string[];
}

/** Os roteiros da suíte: os do dono (no mundo do dono) e os da entrevista (na empresa vazia). */
export type RoteiroDaSuite = RoteiroDono | RoteiroEntrevista;
