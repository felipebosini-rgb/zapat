/**
 * As 9 ferramentas da secretária (plano 8) e o executor. O modelo só PEDE; quem executa, com as
 * travas da agenda (R1, R3, R4, R5, R10, R12), é o backend.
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
import {
  ErroSecretariaAgenda,
  type PropostaAberta,
  type SecretariaAgenda,
} from "../db/secretaria-agenda.ts";
import { ErroSecretaria, type SecretariaConversas, type Vez } from "../db/secretaria-conversas.ts";
import { ehMinutoInteiro, lerDia } from "../dominio/agenda.ts";
import { formatarReais } from "../dominio/dinheiro.ts";
import {
  type ContextoConversa,
  MOTIVOS_DONO_DO_MODELO,
  PROPOSTA_VALIDADE_MINUTOS,
  RESUMO_AVISO_MAX,
} from "../dominio/secretaria.ts";
import { lerUuid } from "../dominio/uuid.ts";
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
      "Cria a PROPOSTA de um novo agendamento (ainda não grava na agenda). Devolve um resumo pronto: mostre-o ao cliente e pergunte se pode confirmar. A proposta vale 15 minutos e não reserva o horário. O preço é sempre o do serviço.",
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
      "Executa a proposta aberta (marcar, remarcar ou cancelar). Só funciona depois de o cliente ter visto o resumo e respondido que sim na mensagem seguinte; sem isso a ferramenta recusa. Nunca confirme na mesma resposta em que propôs.",
    input_schema: esquema({ proposta_id: UUID }, ["proposta_id"]),
  },
  {
    name: "meus_agendamentos",
    description:
      "Lista os agendamentos futuros deste cliente (o telefone desta conversa). Use antes de remarcar ou cancelar.",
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
      "Cria a PROPOSTA de cancelar um agendamento do cliente. Mostre o resumo e peça o sim antes de confirmar.",
    input_schema: esquema(
      { agendamento_id: { ...UUID, description: "Id de meus_agendamentos." } },
      ["agendamento_id"],
    ),
  },
  {
    name: "chamar_dono",
    description:
      "Passa a conversa para o responsável pelo negócio: pedido de desconto ou orçamento, reclamação, assunto delicado, o cliente pediu para falar com o responsável ou você não sabe responder. Depois de chamar, avise o cliente de que o responsável vai continuar o atendimento; você não responde mais nesta conversa.",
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

/** As 9 ferramentas, em ordem fixa e com as chaves ordenadas. */
export const DEFINICOES_FERRAMENTAS: readonly DefinicaoFerramenta[] =
  DEFINICOES_BRUTAS.map(ordenar);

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
  pedir_reforco: z.strictObject({ motivo: z.string().min(1).max(200) }),
} as const satisfies Record<NomeFerramenta, z.ZodType>;

const ehNomeDeFerramenta = (nome: string): nome is NomeFerramenta =>
  (NOMES_FERRAMENTAS as readonly string[]).includes(nome);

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
    (erro instanceof ErroSecretaria || erro instanceof ErroSecretariaAgenda) &&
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
  /** Estado do turno que as ferramentas leem e escrevem. */
  readonly turno: {
    chamouDono: boolean;
    /** O resumo canônico da última proposta criada neste turno (a guarda R5 confere o texto). */
    resumoDaProposta: string | null;
  };
}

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

const PRECO_NAO_INFORMADO = "o estabelecimento informa";

const ORIENTACAO_DONO =
  "Diga ao cliente que o responsável vai continuar o atendimento por aqui, em breve.";

function lerInicio(texto: string): Date | null {
  const d = new Date(texto);
  return ehMinutoInteiro(d) ? d : null;
}

/** Executa uma chamada de ferramenta. Nunca lança, exceto `VezPerdidaNoTurno`. */
export async function executarFerramenta(
  amb: AmbienteFerramentas,
  nome: string,
  entradaBruta: unknown,
): Promise<ResultadoFerramenta> {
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
    if (ehVezPerdida(erro)) {
      throw new VezPerdidaNoTurno();
    }
    // Só tipo e código: a mensagem do erro e a entrada nunca vão ao log.
    amb.log.error(
      {
        ferramenta: nome,
        tipo: erro instanceof Error ? erro.name : "desconhecido",
        codigo:
          erro instanceof ErroSecretaria || erro instanceof ErroSecretariaAgenda
            ? erro.codigo
            : "inesperado",
      },
      "ferramenta falhou",
    );
    return recusa("erro_interno");
  }
}

async function chamarDonoDoSistema(
  amb: AmbienteFerramentas,
  motivo: "limite_agendamentos",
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
      return ok({
        servicos: servicos.map((s) => ({
          id: s.id,
          nome: s.nome,
          duracao_min: s.duracaoMin,
          preco: s.precoCentavos === null ? PRECO_NAO_INFORMADO : formatarReais(s.precoCentavos),
          profissionais: s.profissionais.map((p) => ({ id: p.id, nome: p.nome })),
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
          proximo_passo: "Mostre o resumo ao cliente e pergunte se pode confirmar.",
        });
      }
      return recusaDaProposta(amb, r.motivo);
    }

    case "confirmar_agendamento": {
      const propostaId = lerUuid(e.proposta_id);
      if (propostaId === null) {
        return recusa("dado_invalido");
      }
      // R5: com a proposta aberta, o "sim" do cliente é conferido ANTES de ir ao banco. Qualquer
      // outro id (inexistente, vencida, substituída, já confirmada) o banco decide, e nada novo grava.
      const aberta = await agenda.propostaAberta(ctx);
      if (aberta?.id === propostaId && !(await amb.conferirConfirmacao(aberta))) {
        return recusa("sem_confirmacao_do_cliente", "Mostre o resumo e peça um sim.");
      }
      const r = await agenda.confirmarProposta(ctx, vez, propostaId);
      if (r.ok) {
        amb.turno.resumoDaProposta = null;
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
      }
      return recusa("erro_interno");
    }

    case "meus_agendamentos": {
      const lista = await agenda.agendamentosDoCliente(ctx);
      return ok({
        agendamentos: lista.map((a) => ({
          id: a.id,
          servico: a.servicoNome,
          profissional: a.profissionalNome,
          dia: a.dia,
          hora: a.rotulo,
          pode_alterar: a.podeAlterar,
        })),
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

async function recusaDaProposta(
  amb: AmbienteFerramentas,
  motivo: "indisponivel" | "limite_agendamentos" | "dado_invalido",
): Promise<ResultadoFerramenta> {
  switch (motivo) {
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
        readonly motivo: "indisponivel" | "dado_invalido" | "nao_encontrado" | "fora_do_prazo";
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
    case "dado_invalido":
      return recusa("dado_invalido");
  }
}
