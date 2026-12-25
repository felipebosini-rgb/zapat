/**
 * As 10 ferramentas da secretária (plano 8; a 10ª, `perguntar_ao_dono`, é da fatia 2.1c-3), as 4
 * dos orçamentos (fatia 2.1a, só para conversa com orçamentos ligados) e o executor. O modelo só
 * PEDE; quem executa, com as travas da agenda (R1, R3, R4, R5, R10, R12), é o backend.
 *
 * Regras que este arquivo cumpre:
 *  - nenhuma ferramenta tem campo de empresa, telefone, cliente, preço ou desconto: tudo isso vem
 *    do `ContextoConversa` montado pelo laço a partir da conversa (R2); o preço é sempre o do serviço;
 *  - além do esquema `strict` que o modelo recebe, a entrada é conferida de novo com Zod `.strict()`
 *    (campo a mais é recusado, nunca ignorado);
 *  - id de outra empresa, de outro telefone ou inexistente dá SEMPRE a mesma recusa;
 *  - recusa volta como `tool_result` com `is_error: true` e um código fixo em português simples
 *    (conta como recusa para o gatilho M2); nenhum detalhe interno, nenhum texto de erro;
 *  - nada aqui lê `e.message` nem registra a entrada da ferramenta: o log leva só tipo e código.
 */
import { z } from "zod";
import { ErroRespostas, type Respostas } from "../db/respostas.ts";
import {
  ErroSecretariaAgenda,
  type PagamentoDaReserva,
  type PropostaAberta,
  type ReservaDoCliente,
  type ResultadoConfirmacao,
  type SecretariaAgenda,
} from "../db/secretaria-agenda.ts";
import { ErroSecretaria, type SecretariaConversas, type Vez } from "../db/secretaria-conversas.ts";
import {
  ErroSecretariaOrcamentos,
  type OrcamentoDoCliente,
  type RegraDePreco,
  type SecretariaOrcamentos,
} from "../db/secretaria-orcamentos.ts";
import { ehMinutoInteiro, lerDia } from "../dominio/agenda.ts";
import { formatarReais } from "../dominio/dinheiro.ts";
import {
  type EstadoOrcamento,
  RESPOSTAS_ORCAMENTO,
  type RespostaOrcamento,
  rotuloDoPreco,
} from "../dominio/orcamentos.ts";
import type { EstadoDevolucao, SituacaoDaReserva } from "../dominio/pagamento.ts";
import { temContato, textoTemValor } from "../dominio/respostas.ts";
import {
  type ContextoConversa,
  MOTIVOS_DONO_DO_MODELO,
  PROPOSTA_VALIDADE_MINUTOS,
  RESUMO_AVISO_MAX,
} from "../dominio/secretaria.ts";
import { lerUuid } from "../dominio/uuid.ts";
import type { CobrancaDaConversa } from "./cobranca.ts";
import { temContatoDePagamento } from "./contatos.ts";
import type { DefinicaoFerramenta } from "./modelo.ts";

// ---------------------------------------------------------------------------------------------
// Definições (o que o modelo enxerga)
// ---------------------------------------------------------------------------------------------

/** Chaves em ordem alfabética em todos os níveis: o prefixo do cache nunca muda por acaso. */
function ordenar<T>(valor: T): T {
  if (Array.isArray(valor)) {
    return valor.map(ordenar) as T;
  }
  if (typeof valor === "object" && valor !== null) {
    const o = valor as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(o)
        .sort()
        .map((k) => [k, ordenar(o[k])]),
    ) as T;
  }
  return valor;
}

const UUID = { type: "string", format: "uuid" } as const;

function esquema(
  propriedades: Record<string, unknown>,
  obrigatorias: readonly string[],
): Readonly<Record<string, unknown>> {
  return {
    type: "object",
    properties: propriedades,
    required: obrigatorias,
    additionalProperties: false,
  };
}

export const NOMES_FERRAMENTAS = [
  "ver_servicos",
  "ver_horarios",
  "propor_agendamento",
  "confirmar_agendamento",
  "meus_agendamentos",
  "remarcar",
  "cancelar",
  "chamar_dono",
  "perguntar_ao_dono",
  "pedir_reforco",
] as const;
export type NomeFerramenta = (typeof NOMES_FERRAMENTAS)[number];

const DEFINICOES_BRUTAS: readonly DefinicaoFerramenta[] = [
  {
    name: "ver_servicos",
    description:
      "Lista os serviços ativos do negócio, com duração, preço (quando o negócio informa preços) e os profissionais que fazem cada um. Use sempre que precisar de um serviço, uma duração ou um preço: nunca responda de memória.",
    input_schema: esquema({}, []),
  },
  {
    name: "ver_horarios",
    description:
      "Lista os horários LIVRES de um serviço num dia (no máximo 40), por profissional. Só mostra o que está livre; não existe motivo para um horário não aparecer. O dia vai de hoje a 59 dias à frente.",
    input_schema: esquema(
      {
        servico_id: { ...UUID, description: "Id do serviço, como devolvido por ver_servicos." },
        dia: { type: "string", format: "date", description: "Dia no formato AAAA-MM-DD." },
        profissional_id: {
          ...UUID,
          description: "Opcional: só os horários deste profissional (id de ver_servicos).",
        },
      },
      ["servico_id", "dia"],
    ),
  },
  {
    name: "propor_agendamento",
    description:
      "Cria a PROPOSTA de um novo agendamento (ainda não grava na agenda). Devolve um resumo pronto: mostre-o ao cliente e pergunte se pode confirmar. A proposta vale 15 minutos e não reserva o horário. O preço é sempre o do serviço. Alguns serviços são pagos ao reservar: o resumo diz.",
    input_schema: esquema(
      {
        servico_id: UUID,
        profissional_id: UUID,
        inicio: {
          type: "string",
          description:
            "Início do horário, exatamente como devolvido por ver_horarios (data e hora ISO 8601).",
        },
        nome_cliente: {
          type: "string",
          description: "Nome que o cliente disse na conversa.",
        },
      },
      ["servico_id", "profissional_id", "inicio", "nome_cliente"],
    ),
  },
  {
    name: "confirmar_agendamento",
    description:
      "Executa a proposta aberta (marcar, remarcar ou cancelar). Só funciona depois de o cliente ter visto o resumo e respondido que sim na mensagem seguinte; sem isso a ferramenta recusa. Nunca confirme na mesma resposta em que propôs. Se o serviço é pago ao reservar, o horário fica reservado e o sistema envia o link de pagamento ao cliente.",
    input_schema: esquema({ proposta_id: UUID }, ["proposta_id"]),
  },
  {
    name: "meus_agendamentos",
    description:
      "Lista os agendamentos futuros deste cliente (o telefone desta conversa). Use antes de remarcar ou cancelar. Traz também as reservas aguardando pagamento: use quando o cliente disser que já pagou, pedir o link de novo ou quiser desistir.",
    input_schema: esquema({}, []),
  },
  {
    name: "remarcar",
    description:
      'Cria a PROPOSTA de remarcar um agendamento do cliente para outro horário (mesmo serviço). Devolve um resumo "de X para Y": mostre ao cliente e peça o sim antes de confirmar.',
    input_schema: esquema(
      {
        agendamento_id: { ...UUID, description: "Id de meus_agendamentos." },
        inicio: {
          type: "string",
          description: "Novo início, exatamente como devolvido por ver_horarios.",
        },
        profissional_id: {
          ...UUID,
          description: "Opcional: outro profissional. Sem ele, o mesmo.",
        },
      },
      ["agendamento_id", "inicio"],
    ),
  },
  {
    name: "cancelar",
    description:
      "Cria a PROPOSTA de cancelar um agendamento do cliente. Mostre o resumo e peça o sim antes de confirmar. Vale também para desistir de uma reserva aguardando pagamento.",
    input_schema: esquema(
      { agendamento_id: { ...UUID, description: "Id de meus_agendamentos." } },
      ["agendamento_id"],
    ),
  },
  {
    name: "chamar_dono",
    description:
      "Passa a conversa para o responsável pelo negócio: pedido de desconto ou orçamento, reclamação, assunto delicado ou o cliente pediu para falar com o responsável. Dúvida sobre o negócio não é aqui: use perguntar_ao_dono. Depois de chamar, avise o cliente de que o responsável vai continuar o atendimento; você não responde mais nesta conversa.",
    input_schema: esquema(
      {
        motivo: { type: "string", enum: [...MOTIVOS_DONO_DO_MODELO] },
        resumo: {
          type: "string",
          description: `Resumo curto para o responsável (até ${RESUMO_AVISO_MAX} caracteres).`,
        },
      },
      ["motivo", "resumo"],
    ),
  },
  {
    name: "perguntar_ao_dono",
    description:
      "Registra para o responsável uma dúvida do cliente SOBRE O NEGÓCIO que não está nas informações do negócio nem nas respostas do negócio (por exemplo, se tem estacionamento ou se aceita animal). Não cala a conversa: diga ao cliente que vai confirmar com o responsável e avisar por aqui, e continue atendendo o resto. Escreva a pergunta de forma geral e curta (até 200 letras), sem nome, telefone nem outro dado do cliente. Uma chamada por dúvida. Preço, desconto, orçamento, reclamação e pedido para falar com o responsável não são por aqui.",
    input_schema: esquema(
      {
        pergunta: {
          type: "string",
          description: "A dúvida, como uma pergunta geral. Exemplo: Tem estacionamento?",
        },
      },
      ["pergunta"],
    ),
  },
  {
    name: "pedir_reforco",
    description:
      "Peça reforço quando não tiver certeza do que o cliente quer ou estiver se enrolando. A conversa passa a ser atendida por um modelo mais forte, sem perder nada do que já foi dito.",
    input_schema: esquema(
      {
        motivo: { type: "string", description: "Por que você pede reforço (até 200 caracteres)." },
      },
      ["motivo"],
    ),
  },
];

/** As 10 ferramentas, em ordem fixa e com as chaves ordenadas. */
export const DEFINICOES_FERRAMENTAS: readonly DefinicaoFerramenta[] =
  DEFINICOES_BRUTAS.map(ordenar);

// ---------------------------------------------------------------------------------------------
// As 4 ferramentas dos orçamentos (só para conversa com `orcamentos_ligados`)
// ---------------------------------------------------------------------------------------------

export const NOMES_FERRAMENTAS_ORCAMENTO = [
  "ver_orcamentos",
  "pedir_orcamento",
  "aplicar_desconto",
  "responder_orcamento",
] as const;
export type NomeFerramentaOrcamento = (typeof NOMES_FERRAMENTAS_ORCAMENTO)[number];

const DEFINICOES_ORCAMENTO_BRUTAS: readonly DefinicaoFerramenta[] = [
  {
    name: "ver_orcamentos",
    description:
      "Lista os orçamentos e pedidos de desconto deste cliente (o telefone desta conversa), com a situação de cada um, o valor e a validade quando já existem. Use antes de responder sobre um orçamento ou de usar responder_orcamento. Nunca cite valor que não esteja aqui ou em ver_servicos.",
    input_schema: esquema({}, []),
  },
  {
    name: "pedir_orcamento",
    description:
      "Registra um pedido de orçamento para o responsável, que vai passar o valor por aqui. Use para serviço 'sob orçamento' ou 'a partir de' (depois de fazer ao cliente as perguntas do serviço, as perguntas_orcamento de ver_servicos) ou para um pedido especial (sem servico_id). Fotos que o cliente mandou seguem junto, sem você vê-las. Nunca estime nem diga o valor.",
    input_schema: esquema(
      {
        servico_id: {
          ...UUID,
          description:
            "Opcional: id do serviço, como devolvido por ver_servicos. Sem ele, é um pedido especial.",
        },
        descricao: {
          type: "string",
          description:
            "O que o cliente quer, em poucas palavras, com as palavras dele (até 1000 caracteres).",
        },
        respostas: {
          type: "array",
          items: { type: "string" },
          description:
            "As respostas do cliente às perguntas do serviço, na mesma ordem das perguntas_orcamento (até 5, cada uma com até 500 caracteres). Pedido especial: lista vazia.",
        },
      },
      ["descricao", "respostas"],
    ),
  },
  {
    name: "aplicar_desconto",
    description:
      "Só use se o cliente PEDIU desconto num serviço de preço fixo. O sistema confere o máximo permitido e calcula o valor: dentro da regra devolve o preço, a porcentagem, o valor com desconto e até quando vale; acima dela o pedido vai ao responsável. Diga ao cliente exatamente o que a ferramenta devolveu, sem refazer a conta.",
    input_schema: esquema(
      {
        servico_id: { ...UUID, description: "Id do serviço, como devolvido por ver_servicos." },
        percentual: {
          type: "integer",
          description: "A porcentagem de desconto que o cliente pediu, de 1 a 100.",
        },
      },
      ["servico_id", "percentual"],
    ),
  },
  {
    name: "responder_orcamento",
    description:
      "Registra a resposta do cliente a um orçamento já enviado (use o id de ver_orcamentos). 'aceito' só vale depois de o cliente responder, na mensagem seguinte ao envio do valor, com um sim claro (por exemplo 'aceito', 'sim', 'fechado'); sem isso a ferramenta recusa. 'recusado' vale quando o cliente disse que não quer.",
    input_schema: esquema(
      {
        orcamento_id: {
          ...UUID,
          description: "Id do orçamento, como devolvido por ver_orcamentos.",
        },
        resposta: { type: "string", enum: [...RESPOSTAS_ORCAMENTO] },
      },
      ["orcamento_id", "resposta"],
    ),
  },
];

/** As 4 dos orçamentos, em ordem fixa e com as chaves ordenadas; vão depois das 10 no pedido. */
export const DEFINICOES_ORCAMENTO: readonly DefinicaoFerramenta[] =
  DEFINICOES_ORCAMENTO_BRUTAS.map(ordenar);

// ---------------------------------------------------------------------------------------------
// Entradas (Zod, estrito)
// ---------------------------------------------------------------------------------------------

const ESQUEMAS = {
  ver_servicos: z.strictObject({}),
  ver_horarios: z.strictObject({
    servico_id: z.string().max(100),
    dia: z.string().max(20),
    profissional_id: z.string().max(100).optional(),
  }),
  propor_agendamento: z.strictObject({
    servico_id: z.string().max(100),
    profissional_id: z.string().max(100),
    inicio: z.string().max(60),
    nome_cliente: z.string().max(400),
  }),
  confirmar_agendamento: z.strictObject({ proposta_id: z.string().max(100) }),
  meus_agendamentos: z.strictObject({}),
  remarcar: z.strictObject({
    agendamento_id: z.string().max(100),
    inicio: z.string().max(60),
    profissional_id: z.string().max(100).optional(),
  }),
  cancelar: z.strictObject({ agendamento_id: z.string().max(100) }),
  chamar_dono: z.strictObject({
    motivo: z.enum(MOTIVOS_DONO_DO_MODELO),
    resumo: z.string().min(1).max(RESUMO_AVISO_MAX),
  }),
  perguntar_ao_dono: z.strictObject({ pergunta: z.string().max(2000) }),
  pedir_reforco: z.strictObject({ motivo: z.string().min(1).max(200) }),
} as const satisfies Record<NomeFerramenta, z.ZodType>;

const ESQUEMAS_ORCAMENTO = {
  ver_orcamentos: z.strictObject({}),
  pedir_orcamento: z.strictObject({
    servico_id: z.string().max(100).optional(),
    descricao: z.string().max(4000),
    respostas: z.array(z.string().max(2000)).max(10),
  }),
  aplicar_desconto: z.strictObject({
    servico_id: z.string().max(100),
    percentual: z.number(),
  }),
  responder_orcamento: z.strictObject({
    orcamento_id: z.string().max(100),
    resposta: z.enum(RESPOSTAS_ORCAMENTO),
  }),
} as const satisfies Record<NomeFerramentaOrcamento, z.ZodType>;

const ehNomeDeFerramenta = (nome: string): nome is NomeFerramenta =>
  (NOMES_FERRAMENTAS as readonly string[]).includes(nome);

const ehNomeDeFerramentaOrcamento = (nome: string): nome is NomeFerramentaOrcamento =>
  (NOMES_FERRAMENTAS_ORCAMENTO as readonly string[]).includes(nome);

// ---------------------------------------------------------------------------------------------
// Execução
// ---------------------------------------------------------------------------------------------

/** A vez do turno acabou (outro processo a pegou ou ela venceu): o turno inteiro para, sem gravar. */
export class VezPerdidaNoTurno extends Error {
  constructor() {
    super("vez_perdida");
    this.name = "VezPerdidaNoTurno";
  }
}

/** `vez_perdida` existe em duas classes de erro (agenda e conversas): trata-se pelo código. */
export function ehVezPerdida(erro: unknown): boolean {
  return (
    (erro instanceof ErroSecretaria ||
      erro instanceof ErroSecretariaAgenda ||
      erro instanceof ErroSecretariaOrcamentos ||
      erro instanceof ErroRespostas) &&
    erro.codigo === "vez_perdida"
  );
}

export interface LogFerramentas {
  /** Só tipo e código; nunca texto da conversa, entrada de ferramenta ou bloco do modelo. */
  readonly error: (campos: Record<string, string | number | boolean>, msg: string) => void;
}

/** O que o laço deixa disponível para as ferramentas durante o turno. */
export interface AmbienteFerramentas {
  /** Montado pelo backend a partir da conversa; nenhuma ferramenta recebe nada disso do modelo. */
  readonly ctx: ContextoConversa;
  readonly vez: Vez;
  readonly agenda: SecretariaAgenda;
  readonly conversas: SecretariaConversas;
  readonly log: LogFerramentas;
  /** R5: as três condições do "sim" (proposta mostrada, resposta seguinte, "sim" claro). */
  readonly conferirConfirmacao: (proposta: PropostaAberta) => Promise<boolean>;
  /** Sobe a conversa para o modelo de reforço (M2), se a estratégia e o estado deixam. */
  readonly pedirReforco: () => Promise<"subiu" | "ja_em_reforco" | "nao_disponivel">;
  /**
   * Os orçamentos (fatia 2.1a). Ausente (módulo não montado, como nos testes antigos): as 4
   * ferramentas novas dão `ferramenta_desconhecida` e `ver_servicos` fica como era.
   */
  readonly orcamentos?: OrcamentosDoAmbiente;
  /**
   * As respostas do negócio (fatia 2.1c-3). Ausente: `perguntar_ao_dono` dá `ferramenta_desconhecida`.
   * A pergunta entra só pela vez do turno (`criarPergunta`); nada disso vem do modelo.
   */
  readonly respostas?: Pick<Respostas, "criarPergunta">;
  /**
   * A cobrança da conversa (B1, PR C2). Ausente: a conversa não tem pagamento ligado (como hoje): serviço
   * pago segue recusado (`exige_pagamento`) e `meus_agendamentos` não traz reservas.
   */
  readonly cobranca?: CobrancaDaConversa;
  /** Estado do turno que as ferramentas leem e escrevem. */
  readonly turno: {
    chamouDono: boolean;
    /** O resumo canônico da última proposta criada neste turno (a guarda R5 confere o texto). */
    resumoDaProposta: string | null;
    /**
     * A reserva que este turno abriu (ou achou aberta): o laço entrega o texto do link logo depois das
     * ferramentas e não chama o modelo de novo. Ausente ou nulo: nenhuma reserva neste turno.
     */
    reserva?: { readonly pagamento: PagamentoDaReserva } | null;
    /**
     * `meus_agendamentos` leu a lista neste turno: o laço põe no texto que sai as reservas que esperam
     * pagamento, relidas na hora de entregar (correção 1, achado 3). Ausente: nenhuma leitura neste turno.
     */
    mostrarLinhas?: boolean;
    /** Neste turno um horário foi confirmado sem pagamento (a guarda confere a afirmação). */
    confirmouSemPagamento?: boolean;
  };
}

/** O que o laço entrega às ferramentas de orçamento. Nada disso vem do modelo. */
export interface OrcamentosDoAmbiente {
  readonly modulo: SecretariaOrcamentos;
  /**
   * A conversa tem orçamentos ligados (decisão congelada na abertura)? Só então valem as 4
   * ferramentas novas, a regra do "sob orçamento" e os campos de desconto e perguntas em `ver_servicos`.
   * Mesmo desligado, o tipo de preço continua protegendo o que `ver_servicos` mostra.
   */
  readonly ligados: boolean;
  /**
   * R5 aplicada ao aceite: a secretária MOSTROU o valor depois do envio (mensagem dela nesta conversa
   * com o valor em reais), as mensagens tratadas agora são as primeiras do cliente depois dela e são um
   * "sim" claro (`ehSimClaro` com `PALAVRAS_EXTRAS_DO_ACEITE`), e um "sim" aceita um orçamento só por turno.
   */
  readonly conferirAceite: (orcamento: OrcamentoDoCliente) => Promise<boolean>;
}

/** As palavras a mais que valem como "sim" só no aceite de um orçamento (decisão 7 do plano). */
export const PALAVRAS_EXTRAS_DO_ACEITE = ["aceito", "aceita", "topo"] as const;

export interface ResultadoFerramenta {
  /** Texto do `tool_result` (JSON). Nunca leva detalhe interno. */
  readonly conteudo: string;
  /** `is_error`: a recusa conta para o gatilho das 2 recusas seguidas (M2). */
  readonly erro: boolean;
}

const ok = (dados: Record<string, unknown>): ResultadoFerramenta => ({
  conteudo: JSON.stringify(dados),
  erro: false,
});

const recusa = (codigo: string, orientacao?: string): ResultadoFerramenta => ({
  conteudo: JSON.stringify(
    orientacao === undefined ? { erro: codigo } : { erro: codigo, orientacao },
  ),
  erro: true,
});

/** Como `recusa`, com campos a mais no resultado (só dados que o backend montou). */
const recusaComDados = (
  codigo: string,
  orientacao: string,
  dados: Record<string, unknown>,
): ResultadoFerramenta => ({
  conteudo: JSON.stringify({ erro: codigo, orientacao, ...dados }),
  erro: true,
});

const PRECO_NAO_INFORMADO = "o estabelecimento informa";

const ORIENTACAO_DONO =
  "Diga ao cliente que o responsável vai continuar o atendimento por aqui, em breve.";

const MENSAGEM_EXIGE_PAGAMENTO =
  "Este serviço é pago ao reservar e ainda não dá para marcar por aqui: use chamar_dono.";

const MENSAGEM_PAGO_FALE_COM_A_EMPRESA =
  "Este atendimento já foi pago: não cancele. Use chamar_dono para o responsável combinar o cancelamento com o cliente.";

const MENSAGEM_PAGAMENTO_INDISPONIVEL =
  "O pagamento online não está disponível agora: use chamar_dono.";

const MENSAGEM_LIMITE_RESERVAS =
  "O cliente já tem 2 reservas aguardando pagamento: ele precisa pagar ou desistir de uma antes.";

const MENSAGEM_PAGAMENTO_MUDOU =
  "A forma de pagamento deste serviço mudou: refaça a proposta e peça um novo sim.";

const MENSAGEM_ORCAMENTO_USADO =
  "Este orçamento já foi usado em outro atendimento: refaça a proposta.";

const MENSAGEM_AGUARDANDO_PAGAMENTO =
  "Esta reserva ainda aguarda pagamento e não pode ser remarcada: desista dela e faça outra.";

function lerInicio(texto: string): Date | null {
  const d = new Date(texto);
  return ehMinutoInteiro(d) ? d : null;
}

/** Só tipo e código: a mensagem do erro e a entrada nunca vão ao log. `VezPerdidaNoTurno` sobe. */
function recusaDoErro(amb: AmbienteFerramentas, nome: string, erro: unknown): ResultadoFerramenta {
  if (ehVezPerdida(erro)) {
    throw new VezPerdidaNoTurno();
  }
  amb.log.error(
    {
      ferramenta: nome,
      tipo: erro instanceof Error ? erro.name : "desconhecido",
      codigo:
        erro instanceof ErroSecretaria ||
        erro instanceof ErroSecretariaAgenda ||
        erro instanceof ErroSecretariaOrcamentos ||
        erro instanceof ErroRespostas
          ? erro.codigo
          : "inesperado",
    },
    "ferramenta falhou",
  );
  return recusa("erro_interno");
}

/** Executa uma chamada de ferramenta. Nunca lança, exceto `VezPerdidaNoTurno`. */
export async function executarFerramenta(
  amb: AmbienteFerramentas,
  nome: string,
  entradaBruta: unknown,
): Promise<ResultadoFerramenta> {
  // Depois do link enviado no turno, a conversa espera o cliente: só `chamar_dono` ainda vale.
  if (amb.turno.reserva !== undefined && amb.turno.reserva !== null && nome !== "chamar_dono") {
    return recusa(
      "reserva_enviada",
      "O link acabou de ser enviado ao cliente: espere a próxima mensagem dele.",
    );
  }
  if (ehNomeDeFerramentaOrcamento(nome)) {
    return executarFerramentaDeOrcamento(amb, nome, entradaBruta);
  }
  if (!ehNomeDeFerramenta(nome)) {
    return recusa("ferramenta_desconhecida");
  }
  const esquemaDaFerramenta = ESQUEMAS[nome];
  const lida = esquemaDaFerramenta.safeParse(entradaBruta);
  if (!lida.success) {
    return recusa("entrada_invalida", "Confira os campos da ferramenta e tente de novo.");
  }
  // Depois de chamar o dono a secretária não mexe mais na agenda (R8).
  if (amb.turno.chamouDono && nome !== "chamar_dono") {
    return recusa("conversa_com_o_responsavel", ORIENTACAO_DONO);
  }
  try {
    return await executar(amb, nome, lida.data as Record<string, unknown>);
  } catch (erro) {
    return recusaDoErro(amb, nome, erro);
  }
}

async function chamarDonoDoSistema(
  amb: AmbienteFerramentas,
  motivo: "limite_agendamentos" | "orcamento" | "desconto" | "outro",
  resumo: string,
): Promise<void> {
  const r = await amb.conversas.chamarDono(amb.vez, { motivo, resumo });
  if (r.ok) {
    amb.turno.chamouDono = true;
  }
}

async function executar(
  amb: AmbienteFerramentas,
  nome: NomeFerramenta,
  e: Record<string, unknown>,
): Promise<ResultadoFerramenta> {
  const { ctx, vez, agenda } = amb;
  switch (nome) {
    case "ver_servicos": {
      const servicos = await agenda.servicosDaSecretaria(ctx);
      // Com o módulo de orçamentos montado, o tipo de preço de cada serviço vem do banco: o número
      // interno de "sob orçamento" nunca sai daqui (R18), mesmo numa conversa de orçamentos desligados.
      const regras =
        amb.orcamentos === undefined
          ? null
          : new Map((await amb.orcamentos.modulo.regrasDePreco(ctx)).map((r) => [r.servicoId, r]));
      return ok({
        servicos: servicos.map((s) => ({
          id: s.id,
          nome: s.nome,
          duracao_min: s.duracaoMin,
          preco: s.precoCentavos === null ? PRECO_NAO_INFORMADO : formatarReais(s.precoCentavos),
          profissionais: s.profissionais.map((p) => ({ id: p.id, nome: p.nome })),
          ...(regras === null || amb.orcamentos === undefined
            ? {}
            : camposDeOrcamento(s.precoCentavos, regras.get(s.id), amb.orcamentos.ligados)),
        })),
      });
    }

    case "ver_horarios": {
      const servicoId = lerUuid(e.servico_id);
      const dia = lerDia(e.dia);
      const profissionalBruto = e.profissional_id;
      const profissionalId =
        profissionalBruto === undefined ? undefined : lerUuid(profissionalBruto);
      if (servicoId === null || dia === null || profissionalId === null) {
        return recusa("dado_invalido");
      }
      // Id de outra empresa e id inexistente dão a mesma recusa: só o que a lista de serviços mostra.
      const servicos = await agenda.servicosDaSecretaria(ctx);
      const servico = servicos.find((s) => s.id === servicoId);
      if (servico === undefined) {
        return recusa("servico_nao_encontrado", "Use um id devolvido por ver_servicos.");
      }
      if (
        profissionalId !== undefined &&
        !servico.profissionais.some((p) => p.id === profissionalId)
      ) {
        return recusa("profissional_nao_encontrado", "Use um profissional deste serviço.");
      }
      const horarios = await agenda.horariosDaSecretaria(ctx, servicoId, dia, profissionalId);
      return ok({
        dia,
        horarios: horarios.map((h) => ({
          profissional_id: h.profissionalId,
          profissional: h.profissionalNome,
          inicio: h.inicio.toISOString(),
          hora: h.rotulo,
        })),
        ...(horarios.length === 0
          ? { observacao: "Nenhum horário livre neste dia para este serviço." }
          : {}),
      });
    }

    case "propor_agendamento": {
      const servicoId = lerUuid(e.servico_id);
      const profissionalId = lerUuid(e.profissional_id);
      const inicio = lerInicio(String(e.inicio));
      if (servicoId === null || profissionalId === null || inicio === null) {
        return recusa("dado_invalido");
      }
      const semAceite = await exigeAceiteParaSobOrcamento(amb, servicoId);
      if (semAceite !== null) {
        return semAceite;
      }
      const seq = (await amb.conversas.ultimasSeqs(ctx.empresaId, ctx.conversaId)).cliente;
      const r = await agenda.proporMarcacao(
        ctx,
        vez,
        { servicoId, profissionalId, inicio, nomeCliente: String(e.nome_cliente) },
        seq,
      );
      if (r.ok) {
        amb.turno.resumoDaProposta = r.resumo;
        return ok({
          proposta_id: r.propostaId,
          resumo: r.resumo,
          vale_por_minutos: PROPOSTA_VALIDADE_MINUTOS,
          proximo_passo:
            r.pagaAoReservar === true
              ? "Mostre o resumo ao cliente, dizendo que este serviço é pago ao reservar, e pergunte se pode confirmar. Depois do sim, o horário fica reservado por 15 minutos e o sistema envia o link de pagamento: não prometa outra forma de pagar nem escreva endereço."
              : "Mostre o resumo ao cliente e pergunte se pode confirmar.",
        });
      }
      return recusaDaProposta(amb, r.motivo);
    }

    case "confirmar_agendamento": {
      const propostaId = lerUuid(e.proposta_id);
      if (propostaId === null) {
        return recusa("dado_invalido");
      }
      const semAceite = await exigeAceiteNaConfirmacao(amb, propostaId);
      if (semAceite !== null) {
        return semAceite;
      }
      // R5: com a proposta aberta, o "sim" do cliente é conferido ANTES de ir ao banco. Qualquer
      // outro id (inexistente, vencida, substituída, já confirmada) o banco decide, e nada novo grava.
      const aberta = await agenda.propostaAberta(ctx);
      if (aberta?.id === propostaId && !(await amb.conferirConfirmacao(aberta))) {
        return recusa("sem_confirmacao_do_cliente", "Mostre o resumo e peça um sim.");
      }
      const r = await agenda.confirmarProposta(ctx, vez, propostaId);
      if (r.ok) {
        // Com cobrança, a resposta da agenda nunca diz "confirmado": o texto do pagamento é desta conversa.
        if (r.pagamento !== undefined) {
          if (amb.cobranca === undefined) {
            amb.log.error(
              { codigo: "reserva_sem_cobranca" },
              "reserva paga numa conversa sem cobrança",
            );
            return recusa("erro_interno");
          }
          return reservaDoPagamento(amb, amb.cobranca, r, r.pagamento);
        }
        amb.turno.resumoDaProposta = null;
        // Só marcar e remarcar confirmam um horário: cancelar libera outro, e "confirmado" não vale para ele.
        if (r.tipo === "marcar" || r.tipo === "remarcar") {
          amb.turno.confirmouSemPagamento = true;
        }
        return ok({ ok: true, tipo: r.tipo, resumo: r.resumo, repetido: r.repetido });
      }
      switch (r.motivo) {
        case "nao_encontrada":
          return recusa("proposta_nao_encontrada", "Faça uma nova proposta.");
        case "vencida":
          return recusa(
            "proposta_vencida",
            "A proposta venceu: refaça a proposta e peça um novo sim.",
          );
        case "indisponivel":
          return recusa(
            "horario_indisponivel",
            "Esse horário foi ocupado: ofereça outro com ver_horarios.",
          );
        case "limite_agendamentos":
          await chamarDonoDoSistema(
            amb,
            "limite_agendamentos",
            "O cliente atingiu o limite de agendamentos futuros marcados pela secretária.",
          );
          return recusa("limite_agendamentos", ORIENTACAO_DONO);
        case "ja_alterado":
          return recusa(
            "ja_alterado",
            "O agendamento já foi alterado: confira com meus_agendamentos.",
          );
        case "fora_do_prazo":
          return recusa("fora_do_prazo", "Já passou do prazo para alterar: chame o responsável.");
        case "exige_pagamento":
          return recusa("exige_pagamento", MENSAGEM_EXIGE_PAGAMENTO);
        case "pago_fale_com_a_empresa":
          return recusa("pago_fale_com_a_empresa", MENSAGEM_PAGO_FALE_COM_A_EMPRESA);
        case "pagamento_indisponivel":
          return recusa("pagamento_indisponivel", MENSAGEM_PAGAMENTO_INDISPONIVEL);
        case "limite_reservas":
          return recusa("limite_reservas", MENSAGEM_LIMITE_RESERVAS);
        case "pagamento_mudou":
          return recusa("pagamento_mudou", MENSAGEM_PAGAMENTO_MUDOU);
        case "orcamento_usado":
          return recusa("orcamento_usado", MENSAGEM_ORCAMENTO_USADO);
      }
      return recusa("erro_interno");
    }

    case "meus_agendamentos": {
      const lista = await agenda.agendamentosDoCliente(ctx);
      const agendamentos = lista.map((a) => ({
        id: a.id,
        servico: a.servicoNome,
        profissional: a.profissionalNome,
        dia: a.dia,
        hora: a.rotulo,
        pode_alterar: a.podeAlterar,
      }));
      if (amb.cobranca === undefined) {
        return ok({ agendamentos });
      }
      const { reservas, falhou } = await reservasComPagamento(amb, amb.cobranca);
      amb.turno.mostrarLinhas = true;
      return ok({
        agendamentos,
        reservas: reservas.map(descreverReserva),
        ...(reservas.length === 0 ? {} : { orientacao: ORIENTACAO_RESERVAS }),
        ...(falhou ? { aviso: AVISO_ABERTURA_FALHOU } : {}),
      });
    }

    case "remarcar": {
      const agendamentoId = lerUuid(e.agendamento_id);
      const inicio = lerInicio(String(e.inicio));
      const profissionalBruto = e.profissional_id;
      const profissionalId =
        profissionalBruto === undefined ? undefined : lerUuid(profissionalBruto);
      if (agendamentoId === null || inicio === null || profissionalId === null) {
        return recusa("dado_invalido");
      }
      const seq = (await amb.conversas.ultimasSeqs(ctx.empresaId, ctx.conversaId)).cliente;
      const r = await agenda.proporRemarcacao(
        ctx,
        vez,
        agendamentoId,
        profissionalId === undefined ? { inicio } : { inicio, profissionalId },
        seq,
      );
      return respostaDeProposta(amb, r);
    }

    case "cancelar": {
      const agendamentoId = lerUuid(e.agendamento_id);
      if (agendamentoId === null) {
        return recusa("dado_invalido");
      }
      const seq = (await amb.conversas.ultimasSeqs(ctx.empresaId, ctx.conversaId)).cliente;
      const r = await agenda.proporCancelamento(ctx, vez, agendamentoId, seq);
      return respostaDeProposta(amb, r);
    }

    case "chamar_dono": {
      const r = await amb.conversas.chamarDono(vez, {
        motivo: e.motivo as (typeof MOTIVOS_DONO_DO_MODELO)[number],
        resumo: String(e.resumo),
      });
      if (!r.ok) {
        return recusa("dado_invalido");
      }
      amb.turno.chamouDono = true;
      return ok({ ok: true, orientacao: ORIENTACAO_DONO });
    }

    case "perguntar_ao_dono": {
      if (amb.respostas === undefined) {
        return recusa("ferramenta_desconhecida");
      }
      // Quebras de linha e espaços repetidos viram um espaço só: a pergunta é uma linha.
      const pergunta = String(e.pergunta).replace(/\s+/gu, " ").trim();
      // Chave Pix, documento ou telefone na pergunta do cliente voltaria num bloco do sistema (as
      // respostas do negócio), e o bloco do sistema é permitido na guarda de contato: por isso a recusa.
      if (textoTemValor(pergunta) || temContato(pergunta) || temContatoDePagamento(pergunta)) {
        return recusa(
          "pergunta_com_valor_ou_contato",
          "Escreva a pergunta sem valor, telefone ou e-mail. Preço, desconto e orçamento não são por aqui.",
        );
      }
      const r = await amb.respostas.criarPergunta(vez, pergunta);
      if (r === "limite") {
        return ok({
          situacao: "limite",
          proximo_passo:
            "Já há 3 perguntas deste cliente esperando. Diga que o responsável ainda vai responder. Não registre outra.",
        });
      }
      if (r === "invalida") {
        return recusa("pergunta_invalida", "Escreva uma pergunta só, curta, com até 200 letras.");
      }
      // `criada` e `repetida`: a mesma resposta ao cliente (a repetida não grava outra linha).
      return ok({
        situacao: "registrada",
        proximo_passo:
          "Pergunta registrada. Diga ao cliente que vai confirmar com o responsável e avisar por aqui, e continue atendendo o resto.",
      });
    }

    case "pedir_reforco": {
      const situacao = await amb.pedirReforco();
      return ok({
        ok: true,
        situacao,
        orientacao:
          situacao === "subiu"
            ? "Reforço ativado: continue o atendimento."
            : situacao === "ja_em_reforco"
              ? "Você já está em reforço: continue o atendimento."
              : "Reforço indisponível: continue o atendimento ou chame o responsável.",
      });
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Cobrança na conversa (B1, PR C2)
// ---------------------------------------------------------------------------------------------

/** Uma reserva do cliente que não pôde ser aberta para pagamento: ela foi desfeita e nada foi cobrado. */
const AVISO_ABERTURA_FALHOU =
  "O pagamento online de uma reserva falhou e ela foi desfeita; nada foi cobrado. Peça desculpas e ofereça uma nova proposta.";

const ORIENTACAO_RESERVAS =
  "Reserva paga aparece em agendamentos. Se o cliente disser que pagou, diga que está conferindo e que a página do link mostra a situação: nunca diga que o pagamento foi confirmado nem que ele não pagou. O sistema acrescenta o link de cada reserva aguardando pagamento no fim da sua resposta: não escreva endereço. Para desistir de uma reserva, use cancelar com o id dela.";

/** O texto da devolução, como a conversa o diz (o mesmo nos resultados e na lista de reservas). */
const TEXTO_DA_DEVOLUCAO: Readonly<Record<EstadoDevolucao, string>> = {
  pendente: "O valor pago está sendo devolvido.",
  feita: "O valor pago foi devolvido.",
  falhou: "Não conseguimos devolver o valor ainda: use chamar_dono.",
};

/** O nome da situação na lista de reservas de `meus_agendamentos`. */
const SITUACAO_NA_LISTA: Readonly<Partial<Record<SituacaoDaReserva, string>>> = {
  aguardando: "aguardando_pagamento",
  abrindo: "preparando_pagamento",
  teste: "teste_sem_cobranca",
  vencida: "prazo_acabou",
  devolvida: "devolvida",
};

/**
 * Confirmação de serviço pago: a reserva é aberta (o checkout é criado se ainda não foi) e a conversa
 * diz ao modelo o que aconteceu. Só a reserva aberta vira texto de link; as outras situações voltam ao
 * modelo com o próximo passo em palavras.
 */
async function reservaDoPagamento(
  amb: AmbienteFerramentas,
  cobranca: CobrancaDaConversa,
  r: Extract<ResultadoConfirmacao, { readonly ok: true }>,
  pagamento: PagamentoDaReserva,
): Promise<ResultadoFerramenta> {
  const { ctx } = amb;
  let atual: PagamentoDaReserva | null = pagamento;
  if (pagamento.situacao === "abrindo") {
    let abriu = false;
    try {
      abriu = (await cobranca.abrirPagamento(ctx.empresaId, pagamento.cobrancaId)).ok;
    } catch (erro) {
      amb.log.error(
        { tipo: erro instanceof Error ? erro.name : "desconhecido", codigo: "abertura_falhou" },
        "abertura do pagamento falhou",
      );
    }
    if (!abriu) {
      // Outro caminho pode ter aberto a mesma cobrança: se ela está aguardando, a reserva está de pé.
      atual = await reservaAguardandoDepoisDaFalha(amb, pagamento.cobrancaId);
      if (atual === null) {
        await chamarDonoDoSistema(
          amb,
          "outro",
          "O pagamento online falhou ao reservar e o cliente ficou sem o horário.",
        );
        return recusa(
          "pagamento_indisponivel",
          `${ORIENTACAO_DONO} O pagamento online falhou e nada foi cobrado; o horário não ficou reservado.`,
        );
      }
    }
  }
  const base = { ok: true, tipo: r.tipo, resumo: r.resumo, repetido: r.repetido };
  switch (atual.situacao) {
    case "abrindo":
    case "teste":
    case "aguardando":
      amb.turno.reserva = { pagamento: atual };
      return ok({
        ...base,
        situacao: "aguardando_pagamento",
        observacao:
          "O sistema envia agora ao cliente a mensagem com o link e o prazo. O horário só fica confirmado depois do pagamento.",
      });
    case "confirmada":
      return ok({
        ...base,
        situacao: "confirmada",
        dia: atual.dia,
        hora: atual.hora,
        proximo_passo:
          "O pagamento foi recebido e o horário está confirmado: diga isso ao cliente.",
      });
    case "paga_e_cancelada":
      return ok({
        ...base,
        situacao: "paga_e_cancelada",
        proximo_passo:
          "O pagamento foi recebido, mas o atendimento foi cancelado: use chamar_dono para o responsável falar sobre o valor.",
      });
    case "vencida":
      return ok({
        ...base,
        situacao: "vencida",
        proximo_passo:
          "O prazo de pagamento acabou e o horário foi liberado. Se o cliente já pagou, o horário é confirmado se ainda estiver livre; senão, o valor volta. Ofereça uma nova proposta.",
      });
    case "cancelada":
      return ok({
        ...base,
        situacao: "cancelada",
        proximo_passo: "Esta reserva foi cancelada. Ofereça uma nova proposta.",
      });
    case "devolvida":
      return ok({
        ...base,
        situacao: "devolvida",
        ...(atual.devolucao === null
          ? {}
          : { devolucao: TEXTO_DA_DEVOLUCAO[atual.devolucao.estado] }),
        proximo_passo: "Explique isso ao cliente e ofereça uma nova proposta.",
      });
  }
}

/** A reserva da cobrança, se a releitura ainda a acha aguardando pagamento; `null` em qualquer outro caso. */
async function reservaAguardandoDepoisDaFalha(
  amb: AmbienteFerramentas,
  cobrancaId: string,
): Promise<ReservaDoCliente | null> {
  try {
    const lista = await amb.agenda.reservasDoCliente(amb.ctx);
    return lista.find((r) => r.cobrancaId === cobrancaId && r.situacao === "aguardando") ?? null;
  } catch (erro) {
    amb.log.error(
      { tipo: erro instanceof Error ? erro.name : "desconhecido", codigo: "releitura_falhou" },
      "releitura das reservas falhou",
    );
    return null;
  }
}

/**
 * As reservas do cliente para `meus_agendamentos`: abre as que estão `abrindo` (e relê a lista uma
 * vez) e adianta a conferência das `aguardando` e `vencida`. Falha de abertura ou de conferência só
 * vai ao log: não muda a resposta, salvo quando a reserva que ia ser aberta sumiu ou continua
 * `abrindo` (`falhou`: o cliente é avisado de que a reserva foi desfeita).
 */
async function reservasComPagamento(
  amb: AmbienteFerramentas,
  cobranca: CobrancaDaConversa,
): Promise<{ reservas: ReservaDoCliente[]; falhou: boolean }> {
  const { ctx, agenda } = amb;
  let lista = await agenda.reservasDoCliente(ctx);
  let falhou = false;
  const abrindo = lista.filter((r) => r.situacao === "abrindo");
  if (abrindo.length > 0) {
    for (const r of abrindo) {
      try {
        await cobranca.abrirPagamento(ctx.empresaId, r.cobrancaId);
      } catch (erro) {
        amb.log.error(
          { tipo: erro instanceof Error ? erro.name : "desconhecido", codigo: "abertura_falhou" },
          "abertura do pagamento falhou",
        );
      }
    }
    lista = await agenda.reservasDoCliente(ctx);
    for (const r of abrindo) {
      const depois = lista.find((x) => x.cobrancaId === r.cobrancaId);
      if (depois === undefined || depois.situacao === "abrindo") {
        falhou = true;
      }
    }
  }
  for (const r of lista) {
    if (r.situacao !== "aguardando" && r.situacao !== "vencida") {
      continue;
    }
    try {
      await cobranca.adiantarConferencia(ctx.empresaId, r.cobrancaId);
    } catch (erro) {
      amb.log.error(
        { tipo: erro instanceof Error ? erro.name : "desconhecido", codigo: "adiantar_falhou" },
        "adiantar a conferência falhou",
      );
    }
  }
  return { reservas: lista, falhou };
}

/** Uma reserva como `meus_agendamentos` a mostra: sem endereço, sem id de cobrança e sem referência. */
function descreverReserva(r: ReservaDoCliente): Record<string, unknown> {
  return {
    id: r.agendamentoId,
    servico: r.servicoNome,
    dia: r.dia,
    hora: r.hora,
    situacao: SITUACAO_NA_LISTA[r.situacao] ?? "indisponivel",
    ...(r.situacao === "aguardando" || r.situacao === "teste" || r.situacao === "abrindo"
      ? { reservado_ate: r.reservaRotulo }
      : {}),
    // Só a reserva devolvida diz da devolução (decisão A.3 da etapa 2b): nas outras, o campo não sai.
    ...(r.situacao === "devolvida" && r.devolucao !== null
      ? { devolucao: TEXTO_DA_DEVOLUCAO[r.devolucao.estado] }
      : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// Orçamentos (fatia 2.1a)
// ---------------------------------------------------------------------------------------------

/**
 * Os campos que `ver_servicos` acrescenta SÓ para serviço que não é fixo ou que tem desconto
 * (serviço fixo sem desconto sai exatamente como sempre). `preco` troca o número: "a partir de R$ X"
 * ou "sob orçamento" (nunca o número interno). Serviço que o banco não reconhece: sem preço.
 */
function camposDeOrcamento(
  precoCentavos: number | null,
  regra: RegraDePreco | undefined,
  ligados: boolean,
): Record<string, unknown> {
  if (regra === undefined) {
    return { preco: PRECO_NAO_INFORMADO };
  }
  const desconto =
    ligados && regra.tipoPreco === "fixo" && regra.descontoMaximoPct !== null
      ? { desconto_ate_percentual: regra.descontoMaximoPct }
      : {};
  if (regra.tipoPreco === "fixo") {
    return Object.keys(desconto).length === 0 ? {} : { tipo_preco: "fixo", ...desconto };
  }
  const perguntas = ligados ? { perguntas_orcamento: [...regra.perguntas] } : {};
  if (regra.tipoPreco === "sob_orcamento") {
    return { tipo_preco: regra.tipoPreco, preco: "sob orçamento", ...perguntas };
  }
  return {
    tipo_preco: regra.tipoPreco,
    preco:
      precoCentavos === null
        ? PRECO_NAO_INFORMADO
        : (rotuloDoPreco("a_partir_de", precoCentavos) ?? PRECO_NAO_INFORMADO),
    ...perguntas,
  };
}

const SITUACAO_DO_ORCAMENTO: Readonly<Record<EstadoOrcamento, string>> = {
  esperando_dono: "esperando_o_responsavel",
  enviado: "enviado",
  aceito: "aceito",
  recusado: "recusado",
  vencido: "vencido",
  cancelado: "cancelado",
};

const ORIENTACAO_PEDIDO =
  "Diga ao cliente que o responsável vai passar o valor por aqui, depois de analisar o pedido. Não estime nem cite valor algum; você pode continuar atendendo outros assuntos.";

// Sem ela, "vencido" não diz o que fazer e a secretária só diz que o valor não chegou (orc-07 caiu de 8
// em 12 para 0 em 12 com o prompt novo, 23/12/2026). Os outros estados não ganham a chave.
const ORIENTACAO_VENCIDO =
  "O prazo deste orçamento passou e o valor não vale mais. Diga isso ao cliente, sem citar o valor, e ofereça pedir um novo orçamento com pedir_orcamento.";

async function executarFerramentaDeOrcamento(
  amb: AmbienteFerramentas,
  nome: NomeFerramentaOrcamento,
  entradaBruta: unknown,
): Promise<ResultadoFerramenta> {
  const orc = amb.orcamentos;
  // Conversa sem orçamentos ligados: as 4 não existem, mesmo que o modelo as invente.
  if (orc === undefined || !orc.ligados) {
    return recusa("ferramenta_desconhecida");
  }
  const lida = ESQUEMAS_ORCAMENTO[nome].safeParse(entradaBruta);
  if (!lida.success) {
    return recusa("entrada_invalida", "Confira os campos da ferramenta e tente de novo.");
  }
  if (amb.turno.chamouDono) {
    return recusa("conversa_com_o_responsavel", ORIENTACAO_DONO);
  }
  try {
    return await executarOrcamento(amb, orc, nome, lida.data as Record<string, unknown>);
  } catch (erro) {
    return recusaDoErro(amb, nome, erro);
  }
}

async function executarOrcamento(
  amb: AmbienteFerramentas,
  orc: OrcamentosDoAmbiente,
  nome: NomeFerramentaOrcamento,
  e: Record<string, unknown>,
): Promise<ResultadoFerramenta> {
  const { ctx, vez } = amb;
  switch (nome) {
    case "ver_orcamentos": {
      const lista = await orc.modulo.orcamentosDoCliente(ctx);
      return ok({
        orcamentos: lista.map((o) => ({
          id: o.id,
          tipo: o.origem === "desconto" ? "desconto" : "orcamento",
          servico: o.servico ?? "pedido especial",
          situacao: SITUACAO_DO_ORCAMENTO[o.estado],
          ...(o.valorCentavos === null ? {} : { valor: formatarReais(o.valorCentavos) }),
          ...(o.validoAteRotulo === null ? {} : { valido_ate: o.validoAteRotulo }),
          ...(o.estado === "vencido" ? { orientacao: ORIENTACAO_VENCIDO } : {}),
        })),
        ...(lista.length === 0 ? { observacao: "Este cliente não tem orçamentos." } : {}),
      });
    }

    case "pedir_orcamento": {
      const r = await orc.modulo.pedirOrcamento(ctx, vez, {
        servicoId: e.servico_id === undefined ? null : String(e.servico_id),
        descricao: String(e.descricao),
        respostas: (e.respostas as unknown[]).map(String),
      });
      if (r.ok) {
        return ok({
          orcamento_id: r.orcamentoId,
          situacao: "esperando_o_responsavel",
          fotos_ligadas: r.fotosLigadas,
          orientacao: ORIENTACAO_PEDIDO,
        });
      }
      switch (r.motivo) {
        case "servico_nao_encontrado":
          return recusa("servico_nao_encontrado", "Use um id devolvido por ver_servicos.");
        case "preco_de_tabela":
          return recusa(
            "preco_de_tabela",
            "Este serviço tem preço de tabela: diga o preço de ver_servicos; não precisa de orçamento.",
          );
        case "faltam_respostas":
          return recusaComDados(
            "faltam_respostas",
            "Pergunte ao cliente o que falta, uma pergunta por vez, e só então use pedir_orcamento de novo.",
            { perguntas_que_faltam: r.faltam },
          );
        case "limite_orcamentos":
          // Não depende de o modelo lembrar: o backend chama o dono sozinho.
          await chamarDonoDoSistema(
            amb,
            "orcamento",
            "O cliente já tem o máximo de pedidos de orçamento esperando o responsável.",
          );
          return recusa("limite_orcamentos", ORIENTACAO_DONO);
        case "dado_invalido":
          return recusa("dado_invalido");
      }
      return recusa("erro_interno");
    }

    case "aplicar_desconto": {
      const r = await orc.modulo.aplicarDesconto(
        ctx,
        vez,
        String(e.servico_id),
        e.percentual as number,
      );
      if (r.ok) {
        if (r.situacao === "enviado") {
          return ok({
            situacao: "enviado",
            orcamento_id: r.orcamentoId,
            preco: formatarReais(r.precoCentavos),
            percentual: r.percentual,
            valor_com_desconto: formatarReais(r.valorCentavos),
            valido_ate: r.validoAteRotulo,
            orientacao:
              "Diga ao cliente o preço, a porcentagem e o valor com desconto exatamente como estão aqui, e até quando vale. Não refaça a conta nem arredonde. Pergunte se ele aceita.",
          });
        }
        return ok({
          situacao: "esperando_o_responsavel",
          orcamento_id: r.orcamentoId,
          orientacao:
            "Esse desconto passa do que a secretária pode dar: diga ao cliente que o responsável vai analisar o pedido e passar a resposta por aqui. Não cite valor nem porcentagem; você pode continuar atendendo outros assuntos.",
        });
      }
      switch (r.motivo) {
        case "sem_desconto":
          return recusa(
            "sem_desconto",
            "Este serviço não tem desconto para a secretária dar: use chamar_dono com o motivo desconto.",
          );
        case "precos_desligados":
          return recusa(
            "precos_desligados",
            "Este negócio não informa preços por aqui: não cite valor; use chamar_dono com o motivo desconto.",
          );
        case "so_preco_fixo":
          return recusa(
            "so_preco_fixo",
            "Desconto só vale para serviço de preço fixo: para este, use pedir_orcamento.",
          );
        case "servico_nao_encontrado":
          return recusa("servico_nao_encontrado", "Use um id devolvido por ver_servicos.");
        case "limite_orcamentos":
          await chamarDonoDoSistema(
            amb,
            "desconto",
            "O cliente já tem o máximo de pedidos esperando o responsável e pediu desconto.",
          );
          return recusa("limite_orcamentos", ORIENTACAO_DONO);
        case "dado_invalido":
          return recusa("dado_invalido");
      }
      return recusa("erro_interno");
    }

    case "responder_orcamento": {
      const id = lerUuid(e.orcamento_id);
      if (id === null) {
        return recusa("orcamento_nao_encontrado", "Use um id devolvido por ver_orcamentos.");
      }
      const resposta = e.resposta as RespostaOrcamento;
      // R5 aplicada ao aceite: só o aceite exige o "sim" do cliente, depois do envio do valor.
      let aceiteConferido = false;
      if (resposta === "aceito") {
        // Consulta própria (por id, no SQL): um aceite nunca se perde por excesso de pedidos antigos.
        const item = (await orc.modulo.orcamentosDoCliente(ctx, { id })).find((o) => o.id === id);
        aceiteConferido =
          item !== undefined && item.estado === "enviado" && (await orc.conferirAceite(item));
      }
      const r = await orc.modulo.responderOrcamento(ctx, vez, id, resposta, aceiteConferido);
      if (r.ok) {
        if (r.estado === "recusado") {
          return ok({
            ok: true,
            resposta: "recusado",
            orcamento_id: r.orcamentoId,
            orientacao: "Agradeça com educação e ofereça ajuda com outro assunto.",
          });
        }
        return ok({
          ok: true,
          resposta: "aceito",
          orcamento_id: r.orcamentoId,
          servico: r.servicoNome ?? "pedido especial",
          orientacao:
            r.servicoId === null
              ? "Aceite registrado. Diga ao cliente que o responsável combina o restante por aqui."
              : "Aceite registrado. Ofereça horários deste serviço (ver_horarios) e proponha o agendamento: a proposta usa o valor do orçamento aceito. Não diga outro valor.",
        });
      }
      switch (r.motivo) {
        case "nao_encontrado":
          return recusa("orcamento_nao_encontrado", "Use um id devolvido por ver_orcamentos.");
        case "vencido":
          return recusa(
            "orcamento_vencido",
            "O prazo desse orçamento passou: diga ao cliente e, se ele ainda quiser, use pedir_orcamento para um novo valor.",
          );
        case "ja_respondido":
          return recusa(
            "ja_respondido",
            "Esse orçamento já foi respondido: confira com ver_orcamentos.",
          );
        case "sem_confirmacao_do_cliente":
          return recusa(
            "sem_confirmacao_do_cliente",
            "Mostre o valor do orçamento ao cliente de novo (confira em ver_orcamentos). Pergunte ao cliente se aceita o valor e espere a resposta dele: só um sim claro (por exemplo 'aceito'), dado depois de ele ver o valor, vale.",
          );
        case "dado_invalido":
          return recusa("dado_invalido");
      }
      return recusa("erro_interno");
    }
  }
}

/**
 * Regra "sob orçamento exige aceite" (isolada de propósito, para sair com um commit só se o
 * responsável decidir diferente). Marcar um serviço "sob orçamento" só passa com um orçamento ACEITO,
 * do mesmo telefone e do mesmo serviço, ainda não usado por um agendamento confirmado. O tipo do
 * serviço e o orçamento vêm do banco (nunca do modelo) e valem em toda conversa que tem o módulo de
 * orçamentos, ligada ou não: serviço "sob orçamento" numa conversa sem orçamentos ligados vai ao
 * responsável (`chamar_dono`). Serviço que não está na lista de regras (leitura vazia ou falha) fecha
 * SÓ em conversa ligada; em conversa não ligada segue o caminho de sempre (a agenda decide) e a falha
 * da leitura vai ao log só com tipo e código.
 * "A partir de" e "fixo" não mudam; sem o módulo no ambiente, nada muda. Devolve `null` quando pode
 * seguir, ou a recusa pronta.
 */
async function exigeAceiteParaSobOrcamento(
  amb: AmbienteFerramentas,
  servicoId: string,
): Promise<ResultadoFerramenta | null> {
  const orc = amb.orcamentos;
  if (orc === undefined) {
    return null;
  }
  let regras: Awaited<ReturnType<typeof orc.modulo.regrasDePreco>>;
  try {
    regras = await orc.modulo.regrasDePreco(amb.ctx);
  } catch (erro) {
    // Conversa com orçamentos ligados: sem ler o tipo do serviço, fecha (erro_interno, pelo chamador).
    // Conversa NÃO ligada segue como antes de existir a regra: sem a regra, e a confirmação reconfere.
    if (orc.ligados || ehVezPerdida(erro)) {
      throw erro;
    }
    amb.log.error(
      {
        ferramenta: "propor_agendamento",
        tipo: erro instanceof Error ? erro.name : "desconhecido",
        codigo: "regras_de_preco",
      },
      "leitura das regras de preço falhou",
    );
    return null;
  }
  const regra = regras.find((r) => r.servicoId === servicoId);
  if (regra === undefined) {
    // Fora da lista de regras (inativo, de outra empresa, inventado): fechado só com orçamentos
    // ligados. Sem eles, o caminho de sempre: a agenda decide (e recusa o serviço inativo).
    return orc.ligados
      ? recusa("servico_nao_encontrado", "Use um id devolvido por ver_servicos.")
      : null;
  }
  if (regra.tipoPreco !== "sob_orcamento") {
    return null;
  }
  if (!orc.ligados) {
    return recusa(
      "servico_sob_orcamento",
      "Este serviço é sob orçamento e não dá para marcá-lo por aqui: use chamar_dono (motivo orcamento).",
    );
  }
  // Só os aceitos deste serviço e ainda não usados, cortados no SQL (o limite de 20 não os esconde).
  const lista = await orc.modulo.orcamentosDoCliente(amb.ctx, {
    servicoId,
    estado: "aceito",
    naoUsado: true,
  });
  const aceito = lista.some((o) => o.servicoId === servicoId && o.estado === "aceito" && !o.usado);
  if (aceito) {
    return null;
  }
  return recusa(
    "precisa_orcamento_aceito",
    "Este serviço é sob orçamento: faça as perguntas e use pedir_orcamento; só marque depois que o cliente aceitar o valor.",
  );
}

/**
 * A mesma regra na hora de confirmar: uma proposta aberta de serviço "sob orçamento" sem orçamento
 * aceito ligado a ela (nasceu antes da regra, ou o aceite não existia) não vira agendamento. O que a
 * agenda já confere (o aceite continua vivo, com o mesmo valor) segue com ela.
 */
async function exigeAceiteNaConfirmacao(
  amb: AmbienteFerramentas,
  propostaId: string,
): Promise<ResultadoFerramenta | null> {
  const orc = amb.orcamentos;
  if (orc === undefined || !(await orc.modulo.propostaSobOrcamentoSemAceite(amb.ctx, propostaId))) {
    return null;
  }
  return recusa(
    "precisa_orcamento_aceito",
    "Este serviço é sob orçamento e esta proposta não tem orçamento aceito: não confirme. Faça as perguntas e use pedir_orcamento, ou use chamar_dono.",
  );
}

async function recusaDaProposta(
  amb: AmbienteFerramentas,
  motivo:
    | "indisponivel"
    | "limite_agendamentos"
    | "dado_invalido"
    | "exige_pagamento"
    | "pagamento_indisponivel"
    | "limite_reservas",
): Promise<ResultadoFerramenta> {
  switch (motivo) {
    case "exige_pagamento":
      return recusa("exige_pagamento", MENSAGEM_EXIGE_PAGAMENTO);
    case "pagamento_indisponivel":
      return recusa("pagamento_indisponivel", MENSAGEM_PAGAMENTO_INDISPONIVEL);
    case "limite_reservas":
      return recusa("limite_reservas", MENSAGEM_LIMITE_RESERVAS);
    case "indisponivel":
      return recusa(
        "horario_indisponivel",
        "Esse horário não está livre: ofereça outro com ver_horarios.",
      );
    case "limite_agendamentos":
      // Não depende de o modelo lembrar: o backend chama o dono sozinho.
      await chamarDonoDoSistema(
        amb,
        "limite_agendamentos",
        "O cliente atingiu o limite de agendamentos futuros marcados pela secretária.",
      );
      return recusa("limite_agendamentos", ORIENTACAO_DONO);
    case "dado_invalido":
      return recusa("dado_invalido");
  }
}

async function respostaDeProposta(
  amb: AmbienteFerramentas,
  r:
    | { readonly ok: true; readonly propostaId: string; readonly resumo: string }
    | {
        readonly ok: false;
        readonly motivo:
          | "indisponivel"
          | "dado_invalido"
          | "nao_encontrado"
          | "fora_do_prazo"
          | "pago_fale_com_a_empresa"
          | "aguardando_pagamento";
      },
): Promise<ResultadoFerramenta> {
  if (r.ok) {
    amb.turno.resumoDaProposta = r.resumo;
    return ok({
      proposta_id: r.propostaId,
      resumo: r.resumo,
      vale_por_minutos: PROPOSTA_VALIDADE_MINUTOS,
      proximo_passo: "Mostre o resumo ao cliente e pergunte se pode confirmar.",
    });
  }
  switch (r.motivo) {
    case "indisponivel":
      return recusa(
        "horario_indisponivel",
        "Esse horário não está livre: ofereça outro com ver_horarios.",
      );
    case "nao_encontrado":
      return recusa("agendamento_nao_encontrado", "Use um id de meus_agendamentos.");
    case "fora_do_prazo":
      return recusa("fora_do_prazo", "Já passou do prazo para alterar: chame o responsável.");
    case "pago_fale_com_a_empresa":
      return recusa("pago_fale_com_a_empresa", MENSAGEM_PAGO_FALE_COM_A_EMPRESA);
    case "aguardando_pagamento":
      return recusa("aguardando_pagamento", MENSAGEM_AGUARDANDO_PAGAMENTO);
    case "dado_invalido":
      return recusa("dado_invalido");
  }
}
