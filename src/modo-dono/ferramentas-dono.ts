/**
 * As 25 ferramentas do Modo Dono (14 do plano 8, 8 de configuração da PR C e 3 de configuração guiada)
 * e o executor. Há dois conjuntos: o normal e o de preparação (a entrevista guiada, antes de o
 * negócio ser liberado para clientes), que troca 2 ferramentas. Um conjunto não vê o outro.
 * O modelo só PEDE; quem grava é o sistema,
 * depois do "sim" do dono (R17, `laco-dono.ts`). Regras que este arquivo cumpre:
 *
 *  - nenhuma ferramenta tem campo de empresa, conta, ator, telefone, preço, centavos, desconto ou
 *    percentual: tudo isso vem do `ContextoDono` montado pelo laço a partir da conversa (R2, R16);
 *  - os números de dinheiro e de porcentagem (`valor_escrito_pelo_dono`, `porcentagem_escrita_pelo_dono`,
 *    `limite_escrito_pelo_dono`) valem só se o dono os escreveu numa das mensagens deste turno
 *    (`valor-do-dono.ts`, `porcentagem-do-dono.ts`, R18);
 *  - nenhuma ferramenta de financeiro, de lista ou exportação de clientes, nem de telefones autorizados
 *    (R19): a lista de nomes é fixada por teste;
 *  - além do esquema `strict` que o modelo recebe, a entrada é conferida de novo com Zod
 *    `.strictObject` (campo a mais é recusado, nunca ignorado);
 *  - código de outra conversa, de outro tipo ou inexistente dá SEMPRE a mesma recusa
 *    (`codigo_desconhecido`, "liste de novo"); recusa volta como `tool_result` com `is_error: true`
 *    e um código fixo em português simples (conta para o gatilho M2);
 *  - uma ação por turno: a segunda `preparar_*` é recusada (`um_pedido_por_vez`);
 *  - nada aqui lê `e.message` nem registra a entrada: o log leva só tipo e código.
 */
import { z } from "zod";
import type { ItemDeAgenda, ModoDonoAcoes, MotivoRecusaDono } from "../db/modo-dono-acoes.ts";
import type { VezDono } from "../db/modo-dono-conversas.ts";
import {
  CLIENTE_NOME_MAX,
  MOTIVO_CANCELAMENTO_MAX,
  TITULO_BLOQUEIO_MAX,
} from "../dominio/agenda.ts";
import {
  ACAO_VALIDADE_MINUTOS,
  type ContextoDono,
  ErroModoDono,
  type FilaDaAcao,
  TEXTO_UM_PEDIDO_POR_VEZ,
} from "../dominio/modo-dono.ts";
import type { DefinicaoFerramenta } from "../secretaria/modelo.ts";
import { executarFerramentaDeConfig, type ResultadoDeConfig } from "./ferramentas-config.ts";
import { executarFerramentaDeResposta, type ResultadoDeResposta } from "./ferramentas-respostas.ts";
import { conferirValorDoDono, type MotivoValorDoDono } from "./valor-do-dono.ts";

// ---------------------------------------------------------------------------------------------
// Definições (o que o modelo enxerga)
// ---------------------------------------------------------------------------------------------

/**
 * Chaves em ordem alfabética em todos os níveis (o prefixo do cache nunca muda por acaso), menos as
 * chaves diretas de `properties`: com `strict`, o modelo escreve os campos na ordem declarada, e em
 * ordem alfabética um campo opcional que vem antes de outro some (medido: `hora_fim`, `validade_dias`).
 */
function ordenar<T>(valor: T, ehMapaDePropriedades = false): T {
  if (Array.isArray(valor)) {
    return valor.map((item) => ordenar(item)) as T;
  }
  if (typeof valor === "object" && valor !== null) {
    const o = valor as Record<string, unknown>;
    const chaves = ehMapaDePropriedades ? Object.keys(o) : Object.keys(o).sort();
    return Object.fromEntries(
      chaves.map((k) => [k, ordenar(o[k], !ehMapaDePropriedades && k === "properties")]),
    ) as T;
  }
  return valor;
}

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

/** O formato dos códigos curtos (igual ao `CHECK` do banco): uma letra e 1 a 3 dígitos. */
export const PADRAO_DO_CODIGO = "^[PSABOCQR][1-9][0-9]{0,2}$";

const codigo = (descricao: string) => ({
  type: "string",
  pattern: PADRAO_DO_CODIGO,
  description: descricao,
});
const DIA = { type: "string", format: "date", description: "Dia no formato AAAA-MM-DD." } as const;
const hora = (descricao: string) => ({
  type: "string",
  pattern: "^\\d{2}:\\d{2}$",
  description: descricao,
});

/** Os nomes do conjunto normal (27). */
export const NOMES_FERRAMENTAS_DONO = [
  "ver_agenda",
  "ver_horarios_livres",
  "ver_servicos_e_equipe",
  "ver_pendencias",
  "resumo_do_dia",
  "preparar_bloqueio",
  "preparar_desbloqueio",
  "preparar_marcacao",
  "preparar_remarcacao",
  "preparar_cancelamento",
  "preparar_aprovacao",
  "preparar_recusa",
  "preparar_liberacao",
  "pedir_reforco",
  "ver_configuracao",
  "preparar_preco",
  "preparar_servico_novo",
  "preparar_servico",
  "preparar_horario",
  "preparar_desconto",
  "preparar_informacao",
  "preparar_atendente",
  "preparar_equipe",
  "preparar_perguntas_orcamento",
  "preparar_ligacao",
  "preparar_resposta",
  "preparar_mudar_resposta",
] as const;

/** Os nomes do conjunto de preparação: o normal, com `preparar_servicos_iniciais` e `preparar_semana`. */
export const NOMES_FERRAMENTAS_PREPARACAO = NOMES_FERRAMENTAS_DONO.map((nome) =>
  nome === "preparar_servico_novo"
    ? "preparar_servicos_iniciais"
    : nome === "preparar_horario"
      ? "preparar_semana"
      : nome,
) as readonly NomeTodasAsFerramentas[];

/** Todas as ferramentas que existem, nos dois conjuntos (o `ESQUEMAS` cobre todas). */
const NOMES_TODAS_AS_FERRAMENTAS = [
  ...NOMES_FERRAMENTAS_DONO,
  "preparar_servicos_iniciais",
  "preparar_semana",
] as const;
type NomeTodasAsFerramentas = (typeof NOMES_TODAS_AS_FERRAMENTAS)[number];
export type NomeFerramentaDono = NomeTodasAsFerramentas;

/** As que preparam uma ação (encerram o turno quando dão certo), nos dois conjuntos. */
export const NOMES_QUE_PREPARAM = [
  "preparar_bloqueio",
  "preparar_desbloqueio",
  "preparar_marcacao",
  "preparar_remarcacao",
  "preparar_cancelamento",
  "preparar_aprovacao",
  "preparar_recusa",
  "preparar_liberacao",
  "preparar_preco",
  "preparar_servico_novo",
  "preparar_servico",
  "preparar_horario",
  "preparar_desconto",
  "preparar_informacao",
  "preparar_atendente",
  "preparar_equipe",
  "preparar_perguntas_orcamento",
  "preparar_ligacao",
  "preparar_servicos_iniciais",
  "preparar_semana",
  "preparar_resposta",
  "preparar_mudar_resposta",
] as const satisfies readonly NomeFerramentaDono[];

const DEFINICOES_BRUTAS: readonly DefinicaoFerramenta[] = [
  {
    name: "ver_agenda",
    description:
      "Lista os atendimentos e os bloqueios de um dia (no máximo 40), cada um com um código curto (A1, B2...) e o nome do cliente. Use para 'o que tenho amanhã?'. Sem profissional, mostra todos. Pagamento de cada atendimento: pago true = o cliente já pagou pelo Mercado Pago; aguardando_pagamento = reserva que ainda espera o pagamento; pagamento = outra situação (contestado, devolvido, devolvido em parte), que NÃO é pago: diga o texto dele. Sem nenhum desses campos, não houve pagamento pelo Mercado Pago. O que foi recebido no local fica em Financeiro, no painel: não diga que o cliente não pagou.",
    input_schema: esquema(
      {
        dia: DIA,
        profissional: codigo("Opcional: só este profissional (código P de ver_servicos_e_equipe)."),
      },
      ["dia"],
    ),
  },
  {
    name: "ver_horarios_livres",
    description:
      "Mostra o que está livre num dia, por profissional. Sem serviço, devolve faixas livres ('de 14:00 a 17:30'); com serviço, os horários de início possíveis. Use para 'a Ju está livre sexta?'.",
    input_schema: esquema(
      {
        dia: DIA,
        profissional: codigo("Opcional: só este profissional (código P)."),
        servico: codigo("Opcional: o serviço (código S de ver_servicos_e_equipe)."),
      },
      ["dia"],
    ),
  },
  {
    name: "ver_servicos_e_equipe",
    description:
      "Lista os serviços ativos (código S, duração, preço de tabela) e os profissionais ativos (código P, serviços que faz). Use antes de preparar marcação ou bloqueio, para ter os códigos.",
    input_schema: esquema({}, []),
  },
  {
    name: "ver_pendencias",
    description:
      "Lista os orçamentos e pedidos de desconto esperando o dono (código O), as conversas caladas esperando o dono (código C) e as perguntas de clientes esperando resposta (código Q). Nunca mostra telefone de cliente.",
    input_schema: esquema({}, []),
  },
  {
    name: "resumo_do_dia",
    description:
      "Resumo de um dia: quantos atendimentos e bloqueios, os próximos atendimentos e quantas pendências. Sem dia, hoje. Use para 'como está hoje?'. Os próximos trazem os mesmos campos de pagamento de ver_agenda.",
    input_schema: esquema(
      { dia: { ...DIA, description: "Opcional: AAAA-MM-DD. Sem ele, hoje." } },
      [],
    ),
  },
  {
    name: "preparar_bloqueio",
    description:
      "Prepara bloquear a agenda de UM profissional num dia ou numa faixa de horas (ainda NÃO grava). O sistema mostra o resumo ao dono e só grava depois do sim dele. Título vazio vira o título padrão.",
    input_schema: esquema(
      {
        // D88: obrigatório no esquema enviado à API (o modelo pula opcional que vem antes e não volta); o Zod segue aceitando sem.
        profissional: codigo("Código P do profissional, de ver_servicos_e_equipe. Mande sempre."),
        dia: DIA,
        dia_inteiro: { type: "boolean", description: "true bloqueia o dia todo (sem horas)." },
        hora_inicio: hora("HH:MM, só se dia_inteiro for false."),
        hora_fim: hora("HH:MM, só se dia_inteiro for false."),
        titulo: {
          type: "string",
          description: `Para quê (por exemplo 'Médico'), até ${TITULO_BLOQUEIO_MAX} caracteres. Pode ser vazio.`,
        },
      },
      ["profissional", "dia", "dia_inteiro", "titulo"],
    ),
  },
  {
    name: "preparar_desbloqueio",
    description:
      "Prepara tirar um bloqueio da agenda (ainda NÃO grava). Use o código B mostrado por ver_agenda.",
    input_schema: esquema({ bloqueio: codigo("Código B do bloqueio.") }, ["bloqueio"]),
  },
  {
    name: "preparar_marcacao",
    description:
      "Prepara marcar um atendimento (ainda NÃO grava), com as mesmas regras do painel. Use os códigos S e P de ver_servicos_e_equipe e o nome que o dono disse.",
    input_schema: esquema(
      {
        servico: codigo("Código S do serviço."),
        profissional: codigo("Código P do profissional."),
        dia: DIA,
        hora: hora("HH:MM do início."),
        nome_cliente: { type: "string", description: "Nome do cliente, como o dono disse." },
      },
      ["servico", "profissional", "dia", "hora", "nome_cliente"],
    ),
  },
  {
    name: "preparar_remarcacao",
    description:
      "Prepara remarcar um atendimento para outro dia e hora (ainda NÃO grava). Use o código A de ver_agenda. Sem profissional, fica o mesmo.",
    input_schema: esquema(
      {
        agendamento: codigo("Código A do atendimento."),
        dia: DIA,
        hora: hora("HH:MM do novo início."),
        profissional: codigo("Opcional: outro profissional (código P)."),
      },
      ["agendamento", "dia", "hora"],
    ),
  },
  {
    name: "preparar_cancelamento",
    description: "Prepara cancelar um atendimento (ainda NÃO grava). Use o código A de ver_agenda.",
    input_schema: esquema(
      {
        agendamento: codigo("Código A do atendimento."),
        motivo: {
          type: "string",
          description: `Opcional: o motivo, até ${MOTIVO_CANCELAMENTO_MAX} caracteres.`,
        },
      },
      ["agendamento"],
    ),
  },
  {
    name: "preparar_aprovacao",
    description:
      "Prepara aprovar um orçamento ou desconto com o valor FINAL que o dono escreveu (ainda NÃO grava). valor_escrito_pelo_dono é o número exatamente como o dono escreveu ('350', 'R$ 350,00', '1.200'); se ele não escreveu um valor, não chame: pergunte. Use o código O de ver_pendencias.",
    input_schema: esquema(
      {
        orcamento: codigo("Código O do orçamento."),
        valor_escrito_pelo_dono: {
          type: "string",
          description:
            "O valor, copiado do jeito que o dono escreveu (por exemplo '350' ou '350,00').",
        },
        validade_dias: {
          type: "integer",
          description:
            "Opcional: validade em dias, de 1 a 90. Sem ela, vale a das regras da empresa.",
        },
      },
      ["orcamento", "valor_escrito_pelo_dono"],
    ),
  },
  {
    name: "preparar_recusa",
    description:
      "Prepara recusar um orçamento ou desconto: o negócio não vai orçar (ainda NÃO grava). Use o código O de ver_pendencias.",
    input_schema: esquema(
      {
        orcamento: codigo("Código O do orçamento."),
        motivo: {
          type: "string",
          description: `Opcional: o motivo, até ${MOTIVO_CANCELAMENTO_MAX} caracteres.`,
        },
      },
      ["orcamento"],
    ),
  },
  {
    name: "preparar_liberacao",
    description:
      "Prepara liberar uma conversa calada: a secretária volta a atender o cliente (ainda NÃO grava). Use o código C de ver_pendencias.",
    input_schema: esquema({ conversa: codigo("Código C da conversa.") }, ["conversa"]),
  },
  {
    name: "pedir_reforco",
    description:
      "Peça reforço quando não tiver certeza do que o dono quer ou estiver se enrolando. A conversa passa a ser atendida por um modelo mais forte, sem perder nada.",
    input_schema: esquema(
      {
        motivo: { type: "string", description: "Por que você pede reforço (até 200 caracteres)." },
      },
      ["motivo"],
    ),
  },
  {
    name: "ver_configuracao",
    estrita: false,
    description:
      "Mostra a configuração de um assunto: servicos (todos, ativos e desativados, com código S, duração, preço e forma de cobrança, mais os profissionais ativos com código P), horarios (o horário de funcionamento de cada dia da semana), descontos (desconto máximo geral e de cada serviço, e o valor acima do qual o dono decide), textos (o texto de informações do negócio), atendente (nome, tom, endereço e se diz quanto custa) ou respostas (as respostas guardadas para perguntas de clientes, com código R). Use antes de preparar uma mudança.",
    input_schema: esquema(
      {
        assunto: {
          type: "string",
          enum: ["servicos", "horarios", "descontos", "textos", "atendente", "respostas"],
        },
      },
      ["assunto"],
    ),
  },
  {
    name: "preparar_preco",
    estrita: false,
    description:
      "Prepara mudar o preço de tabela de 1 a 10 serviços ativos (ainda NÃO grava). O sistema mostra o resumo ao dono e só grava depois do sim dele. Cada serviço entra uma vez. Se o dono pediu em porcentagem, por extenso, sem número ou como aumento ou desconto em reais (mais 5, tira 10, sobe 5, aumento de 5 reais), não chame e não calcule: pergunte o preço final em números. Serviço sob orçamento que passa a ter preço: mande o tipo (fixo ou a_partir_de) e o valor na mesma chamada. A mudança vale na hora: se o dono pedir para uma data futura, não chame; diga que não dá para agendar a mudança.",
    input_schema: esquema(
      {
        itens: {
          type: "array",
          items: esquema(
            {
              servico: codigo("Código S do serviço (de ver_configuracao, assunto servicos)."),
              valor_escrito_pelo_dono: {
                type: "string",
                description:
                  "O preço, copiado exatamente como o dono escreveu nesta mensagem (por exemplo 55 ou 55,50). Não mande quando o tipo for sob_orcamento.",
              },
              tipo: {
                type: "string",
                enum: ["manter", "fixo", "a_partir_de", "sob_orcamento"],
                description:
                  "manter = não muda a forma de cobrança (o normal quando o dono só diz o preço). fixo, a_partir_de ou sob_orcamento só quando o dono pedir essa forma.",
              },
            },
            ["servico", "tipo"],
          ),
          description: "De 1 a 10 serviços, cada um uma vez.",
        },
      },
      ["itens"],
    ),
  },
  {
    name: "preparar_servico_novo",
    description:
      "Prepara cadastrar um serviço novo (ainda NÃO grava). O sistema mostra o resumo ao dono e só grava depois do sim dele. Se o dono não disse a duração, ou não disse o preço de um serviço que não é sob orçamento, não chame e não invente: pergunte o que falta e peça para escrever o preço na mesma mensagem.",
    estrita: false,
    input_schema: esquema(
      {
        nome: { type: "string", description: "Nome do serviço, até 120 letras." },
        duracao_min: { type: "integer", description: "Duração em minutos, de 5 a 720." },
        tipo: {
          type: "string",
          enum: ["fixo", "a_partir_de", "sob_orcamento"],
          description:
            "fixo quando o dono só diz o preço. a_partir_de ou sob_orcamento só quando ele pedir essa forma.",
        },
        valor_escrito_pelo_dono: {
          type: "string",
          description:
            "O preço, copiado exatamente como o dono escreveu nesta mensagem (por exemplo 55 ou 55,50). Não mande quando o tipo for sob_orcamento.",
        },
        profissionais: {
          type: "array",
          items: codigo("Código P do profissional (de ver_configuracao, assunto servicos)."),
          description: "Quem faz o serviço (códigos P). Mande vazia se o dono não disse.",
        },
      },
      ["nome", "duracao_min", "tipo", "profissionais"],
    ),
  },
  {
    name: "preparar_servico",
    estrita: false,
    description:
      "Prepara mudar o nome, a duração ou a situação (ativo ou desativado) de um serviço que já existe (ainda NÃO grava). Mande só o que muda. Preço se muda com preparar_preco.",
    input_schema: esquema(
      {
        servico: codigo("Código S do serviço."),
        novo_nome: { type: "string", description: "Nome novo, até 120 letras." },
        duracao_min: { type: "integer", description: "Nova duração em minutos, de 5 a 720." },
        situacao: { type: "string", enum: ["ativo", "desativado"] },
      },
      ["servico"],
    ),
  },
  {
    name: "preparar_horario",
    estrita: false,
    description:
      "Prepara mudar o horário de funcionamento de um ou mais dias da semana, para TODA semana (ainda NÃO grava). Para FECHAR só um dia, use preparar_bloqueio (um profissional por vez). Abrir um dia fora do horário não dá por aqui: diga isso ao dono. Veja antes o horário atual em ver_configuracao (assunto horarios): os intervalos que você manda são o horário COMPLETO do dia, não só a parte que muda.",
    input_schema: esquema(
      {
        dias: {
          type: "array",
          items: {
            type: "string",
            enum: ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"],
          },
          description: "Os dias da semana que passam a ter este horário.",
        },
        intervalos: {
          type: "array",
          items: esquema({ inicio: hora("HH:MM"), fim: hora("HH:MM") }, ["inicio", "fim"]),
          description: "De 0 a 2 intervalos. Lista vazia = fechado.",
        },
        toda_semana: {
          type: "boolean",
          description:
            "true só se o dono disse que vale sempre (todo sábado, aos sábados, de segunda a sexta, a partir de agora). Se ele não disse, não chame: pergunte se é só neste dia ou em todos.",
        },
      },
      ["dias", "intervalos", "toda_semana"],
    ),
  },
  {
    name: "preparar_desconto",
    estrita: false,
    description:
      "Prepara mudar o desconto máximo que a secretária pode dar (geral ou de um serviço) ou o valor acima do qual todo desconto vai ao dono (ainda NÃO grava). Copie a porcentagem e o valor exatamente como o dono escreveu nesta mensagem. Se o dono pediu aumento ou redução (mais 5%, tira 50 reais, aumenta em 5%), não chame e não calcule: pergunte o valor final.",
    input_schema: esquema(
      {
        alvo: { type: "string", enum: ["geral", "servico"] },
        servico: codigo("Só quando o alvo é servico."),
        porcentagem_escrita_pelo_dono: {
          type: "string",
          description: "A porcentagem, copiada como o dono escreveu (por exemplo 15%).",
        },
        limite_escrito_pelo_dono: {
          type: "string",
          description:
            "Só no alvo geral: o valor acima do qual o dono decide, copiado como o dono escreveu.",
        },
        sem_limite: {
          type: "boolean",
          description: "Só no alvo geral: true tira esse valor.",
        },
      },
      ["alvo"],
    ),
  },
  {
    name: "preparar_informacao",
    estrita: false,
    description:
      "Prepara mudar o texto de informações do negócio (ainda NÃO grava): acrescentar um trecho no fim, trocar um trecho por outro ou tirar um trecho. Veja o texto atual em ver_configuracao (assunto textos). Preço e porcentagem não entram neste texto por aqui.",
    input_schema: esquema(
      {
        modo: { type: "string", enum: ["acrescentar", "trocar", "tirar"] },
        trecho_atual: {
          type: "string",
          description: "Em trocar e tirar: o trecho do texto atual, copiado letra por letra.",
        },
        texto_novo: {
          type: "string",
          description: "Em acrescentar e trocar: o texto que entra.",
        },
      },
      ["modo"],
    ),
  },
  {
    name: "preparar_atendente",
    estrita: false,
    description:
      "Prepara mudar o nome da atendente, o tom (formal ou informal), o endereço do negócio ou se a atendente diz quanto custa cada serviço (ainda NÃO grava). Mande só o que muda.",
    input_schema: esquema(
      {
        nome: { type: "string" },
        tom: { type: "string", enum: ["formal", "informal"] },
        endereco: { type: "string" },
        dizer_quanto_custa: { type: "boolean" },
      },
      [],
    ),
  },
  {
    name: "preparar_equipe",
    estrita: false,
    description:
      "Prepara dizer quem atende os clientes e quais serviços cada pessoa faz (ainda NÃO grava). Para pessoa nova, mande o nome; para quem já está na equipe, mande o código P (de ver_configuracao, assunto servicos). A lista de serviços é a lista COMPLETA da pessoa, não só o que muda. Se o dono disser que faz tudo, mande faz_tudo true e servicos vazia. Se ele não disse o nome da pessoa ou o que ela faz, não chame: pergunte. Desativar ou reativar alguém fica só no painel.",
    input_schema: esquema(
      {
        pessoas: {
          type: "array",
          minItems: 1,
          maxItems: 10,
          items: esquema(
            {
              profissional: codigo("Só para quem já está na equipe."),
              nome: {
                type: "string",
                description: "Só para pessoa nova: o nome, como o dono escreveu.",
              },
              faz_tudo: {
                type: "boolean",
                description: "true só se o dono disse que a pessoa faz todos os serviços.",
              },
              servicos: {
                type: "array",
                items: codigo("Código S do serviço (de ver_configuracao, assunto servicos)."),
                description: "Todos os serviços que a pessoa faz. Vazia quando faz_tudo for true.",
              },
            },
            ["faz_tudo", "servicos"],
          ),
        },
      },
      ["pessoas"],
    ),
  },
  {
    name: "preparar_perguntas_orcamento",
    estrita: false,
    description:
      "Prepara as perguntas que a secretária faz ao cliente antes de pedir um orçamento ao dono (ainda NÃO grava). A lista entra no lugar da atual: mande todas. Lista vazia tira as perguntas. Pergunta com preço ou porcentagem não entra.",
    input_schema: esquema(
      {
        servicos: {
          type: "array",
          minItems: 1,
          maxItems: 10,
          items: codigo("Código S do serviço."),
          description: "Os serviços que levam estas perguntas.",
        },
        perguntas: {
          type: "array",
          minItems: 0,
          maxItems: 5,
          items: { type: "string" },
          description: "As perguntas, como o dono escreveu.",
        },
      },
      ["servicos", "perguntas"],
    ),
  },
  {
    name: "preparar_ligacao",
    estrita: false,
    description:
      "Prepara ligar ou desligar o atendimento da secretária aos clientes (ainda NÃO grava). Use só quando o dono pedir para ligar, começar a atender, desligar ou parar de atender.",
    input_schema: esquema(
      { ligar: { type: "boolean", description: "true liga, false desliga." } },
      ["ligar"],
    ),
  },
  {
    name: "preparar_resposta",
    estrita: false,
    description:
      "Prepara responder a pergunta de um cliente com o que o dono disse (ainda NÃO envia nem grava). O sistema mostra ao dono o texto exato e pergunta se é para sempre ou só desta vez: não pergunte você. resposta: o que o dono disse, com a escrita arrumada, sem acrescentar nem mudar informação. pergunta_guardada: opcional, a mesma dúvida escrita de um jeito que sirva para qualquer cliente; sem ela, fica a pergunta do cliente. substitui: o código R da resposta guardada do mesmo assunto, de ver_configuracao (assunto respostas); mande sempre que já houver uma. Mande pergunta_guardada sempre que a pergunta do cliente tiver nome ou dado de alguém.",
    input_schema: esquema(
      {
        pergunta: codigo("Código Q da pergunta do cliente, de ver_pendencias."),
        resposta: { type: "string", description: "O que o dono disse, com a escrita arrumada." },
        pergunta_guardada: {
          type: "string",
          description: "Opcional: a dúvida escrita de um jeito que sirva para qualquer cliente.",
        },
        substitui: codigo("Opcional: código R da resposta guardada do mesmo assunto."),
      },
      ["pergunta", "resposta"],
    ),
  },
  {
    name: "preparar_mudar_resposta",
    estrita: false,
    description:
      "Prepara trocar o texto de uma resposta guardada ou desativá-la (ainda NÃO grava). Use o código R de ver_configuracao (assunto respostas). texto: só para trocar, o que o dono disse, sem acrescentar informação. Desativada, a secretária volta a consultar o dono quando perguntarem.",
    input_schema: esquema(
      {
        resposta: codigo("Código R da resposta guardada, de ver_configuracao (assunto respostas)."),
        acao: { type: "string", enum: ["trocar", "desativar"] },
        texto: { type: "string", description: "Só para trocar: o texto novo, como o dono disse." },
      },
      ["resposta", "acao"],
    ),
  },
];

/** Só no conjunto de preparação: cadastra de 1 a 10 serviços de uma vez (no lugar de `preparar_servico_novo`). */
const DEFINICAO_SERVICOS_INICIAIS: DefinicaoFerramenta = {
  name: "preparar_servicos_iniciais",
  estrita: false,
  description:
    "Prepara cadastrar de 1 a 10 serviços de uma vez (ainda NÃO grava). Mande todos os serviços que o dono disse numa chamada só. O preço é o número que o dono escreveu, nesta mensagem ou nas anteriores desta configuração; se faltar o preço de um serviço que não é sob orçamento, ou se ele escreveu por extenso, não chame: pergunte só os preços que faltam, em números. Se ele não disse o tempo, mande um tempo comum para esse serviço: o resumo mostra como sugestão.",
  input_schema: esquema(
    {
      servicos: {
        type: "array",
        minItems: 1,
        maxItems: 10,
        items: esquema(
          {
            nome: { type: "string", description: "Nome do serviço, até 120 letras." },
            duracao_min: { type: "integer", description: "Duração em minutos, de 5 a 720." },
            tipo: {
              type: "string",
              enum: ["fixo", "a_partir_de", "sob_orcamento"],
              description:
                "fixo quando o dono só diz o preço. a_partir_de ou sob_orcamento só quando ele pedir essa forma.",
            },
            valor_escrito_pelo_dono: {
              type: "string",
              description:
                "O preço, copiado exatamente como o dono escreveu (por exemplo 55 ou 55,50). Não mande quando o tipo for sob_orcamento.",
            },
          },
          ["nome", "duracao_min", "tipo"],
        ),
        description: "Os serviços, cada um com o seu nome, tempo, forma e preço.",
      },
      profissionais: {
        type: "array",
        items: codigo("Código P do profissional (de ver_configuracao, assunto servicos)."),
        description: "Quem faz todos esses serviços (códigos P). Mande vazia se o dono não disse.",
      },
    },
    ["servicos", "profissionais"],
  ),
};

/** Só no conjunto de preparação: o horário da semana inteira (no lugar de `preparar_horario`). */
const DEFINICAO_SEMANA: DefinicaoFerramenta = {
  name: "preparar_semana",
  estrita: false,
  description:
    "Prepara o horário de funcionamento da semana (ainda NÃO grava). Junte num grupo os dias com o mesmo horário; mande todos os dias que o dono disse numa chamada só. Dia que ele não disse fica como está: não mande. Dia fechado: intervalos vazia.",
  input_schema: esquema(
    {
      grupos: {
        type: "array",
        minItems: 1,
        maxItems: 7,
        items: esquema(
          {
            dias: {
              type: "array",
              items: {
                type: "string",
                enum: ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"],
              },
              description: "Os dias da semana que passam a ter este horário.",
            },
            intervalos: {
              type: "array",
              items: esquema({ inicio: hora("HH:MM"), fim: hora("HH:MM") }, ["inicio", "fim"]),
              description: "De 0 a 2 intervalos. Lista vazia = fechado.",
            },
          },
          ["dias", "intervalos"],
        ),
        description: "Grupos de dias com o mesmo horário.",
      },
    },
    ["grupos"],
  ),
};

/**
 * As 25 do conjunto normal, em ordem fixa e com as chaves ordenadas. As de configuração têm
 * `estrita: false`: a API aceita no máximo `MAX_FERRAMENTAS_ESTRITAS` ferramentas estritas por pedido
 * (D61); o Zod confere todas.
 */
export const DEFINICOES_FERRAMENTAS_DONO: readonly DefinicaoFerramenta[] = DEFINICOES_BRUTAS.map(
  (d) => ordenar(d),
);

/**
 * As 25 do conjunto de preparação: as do normal, com `preparar_servicos_iniciais` na posição de
 * `preparar_servico_novo` e `preparar_semana` na de `preparar_horario`.
 */
export const DEFINICOES_FERRAMENTAS_PREPARACAO: readonly DefinicaoFerramenta[] =
  DEFINICOES_BRUTAS.map((d) => {
    if (d.name === "preparar_servico_novo") return ordenar(DEFINICAO_SERVICOS_INICIAIS);
    if (d.name === "preparar_horario") return ordenar(DEFINICAO_SEMANA);
    return ordenar(d);
  });

// ---------------------------------------------------------------------------------------------
// Entradas (Zod, estrito)
// ---------------------------------------------------------------------------------------------

const zCodigo = z.string().regex(new RegExp(PADRAO_DO_CODIGO));
const zDia = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const zHora = z.string().regex(/^\d{2}:\d{2}$/);

const DIAS_DA_SEMANA_NOMES = [
  "domingo",
  "segunda",
  "terca",
  "quarta",
  "quinta",
  "sexta",
  "sabado",
] as const;

const ESQUEMAS = {
  ver_agenda: z.strictObject({ dia: zDia, profissional: zCodigo.optional() }),
  ver_horarios_livres: z.strictObject({
    dia: zDia,
    profissional: zCodigo.optional(),
    servico: zCodigo.optional(),
  }),
  ver_servicos_e_equipe: z.strictObject({}),
  ver_pendencias: z.strictObject({}),
  resumo_do_dia: z.strictObject({ dia: zDia.optional() }),
  preparar_bloqueio: z.strictObject({
    profissional: zCodigo.optional(),
    dia: zDia,
    dia_inteiro: z.boolean(),
    hora_inicio: zHora.optional(),
    hora_fim: zHora.optional(),
    titulo: z.string().max(TITULO_BLOQUEIO_MAX),
  }),
  preparar_desbloqueio: z.strictObject({ bloqueio: zCodigo }),
  preparar_marcacao: z.strictObject({
    servico: zCodigo,
    profissional: zCodigo,
    dia: zDia,
    hora: zHora,
    nome_cliente: z.string().min(1).max(CLIENTE_NOME_MAX),
  }),
  preparar_remarcacao: z.strictObject({
    agendamento: zCodigo,
    dia: zDia,
    hora: zHora,
    profissional: zCodigo.optional(),
  }),
  preparar_cancelamento: z.strictObject({
    agendamento: zCodigo,
    motivo: z.string().max(MOTIVO_CANCELAMENTO_MAX).optional(),
  }),
  preparar_aprovacao: z.strictObject({
    orcamento: zCodigo,
    valor_escrito_pelo_dono: z.string().min(1).max(40),
    validade_dias: z.number().optional(),
  }),
  preparar_recusa: z.strictObject({
    orcamento: zCodigo,
    motivo: z.string().max(MOTIVO_CANCELAMENTO_MAX).optional(),
  }),
  preparar_liberacao: z.strictObject({ conversa: zCodigo }),
  pedir_reforco: z.strictObject({ motivo: z.string().min(1).max(200) }),
  ver_configuracao: z.strictObject({
    assunto: z.enum(["servicos", "horarios", "descontos", "textos", "atendente", "respostas"]),
  }),
  preparar_preco: z.strictObject({
    itens: z
      .array(
        z.strictObject({
          servico: zCodigo,
          valor_escrito_pelo_dono: z.string().optional(),
          tipo: z.enum(["manter", "fixo", "a_partir_de", "sob_orcamento"]),
        }),
      )
      .min(1)
      .max(10),
  }),
  preparar_servico_novo: z.strictObject({
    nome: z.string(),
    duracao_min: z.number().int(),
    tipo: z.enum(["fixo", "a_partir_de", "sob_orcamento"]),
    valor_escrito_pelo_dono: z.string().optional(),
    profissionais: z.array(zCodigo).max(20),
  }),
  preparar_servico: z.strictObject({
    servico: zCodigo,
    novo_nome: z.string().optional(),
    duracao_min: z.number().int().optional(),
    situacao: z.enum(["ativo", "desativado"]).optional(),
  }),
  preparar_horario: z.strictObject({
    dias: z.array(z.enum(DIAS_DA_SEMANA_NOMES)).min(1).max(7),
    intervalos: z.array(z.strictObject({ inicio: zHora, fim: zHora })).max(2),
    toda_semana: z.boolean(),
  }),
  preparar_desconto: z.strictObject({
    alvo: z.enum(["geral", "servico"]),
    servico: zCodigo.optional(),
    porcentagem_escrita_pelo_dono: z.string().optional(),
    limite_escrito_pelo_dono: z.string().optional(),
    sem_limite: z.boolean().optional(),
  }),
  preparar_informacao: z.strictObject({
    modo: z.enum(["acrescentar", "trocar", "tirar"]),
    trecho_atual: z.string().optional(),
    texto_novo: z.string().optional(),
  }),
  preparar_atendente: z.strictObject({
    nome: z.string().optional(),
    tom: z.enum(["formal", "informal"]).optional(),
    endereco: z.string().optional(),
    dizer_quanto_custa: z.boolean().optional(),
  }),
  // Configuração guiada (PR C, etapa 1). As perguntas não têm limite aqui: 6 vai a `texto_invalido`
  // (a mesma regra de `lerPerguntas`), e o esquema enviado ao modelo já diz o máximo de 5.
  preparar_equipe: z.strictObject({
    pessoas: z
      .array(
        z.strictObject({
          profissional: zCodigo.optional(),
          nome: z.string().optional(),
          faz_tudo: z.boolean(),
          servicos: z.array(zCodigo),
        }),
      )
      .min(1)
      .max(10),
  }),
  preparar_perguntas_orcamento: z.strictObject({
    servicos: z.array(zCodigo).min(1).max(10),
    perguntas: z.array(z.string()),
  }),
  preparar_ligacao: z.strictObject({ ligar: z.boolean() }),
  preparar_resposta: z.strictObject({
    pergunta: zCodigo,
    resposta: z.string(),
    pergunta_guardada: z.string().optional(),
    substitui: zCodigo.optional(),
  }),
  preparar_mudar_resposta: z.strictObject({
    resposta: zCodigo,
    acao: z.enum(["trocar", "desativar"]),
    texto: z.string().optional(),
  }),
  preparar_servicos_iniciais: z.strictObject({
    servicos: z
      .array(
        z.strictObject({
          nome: z.string(),
          duracao_min: z.number().int(),
          tipo: z.enum(["fixo", "a_partir_de", "sob_orcamento"]),
          valor_escrito_pelo_dono: z.string().optional(),
        }),
      )
      .min(1)
      .max(10),
    profissionais: z.array(zCodigo).max(20),
  }),
  preparar_semana: z.strictObject({
    grupos: z
      .array(
        z.strictObject({
          dias: z.array(z.enum(DIAS_DA_SEMANA_NOMES)).min(1).max(7),
          intervalos: z.array(z.strictObject({ inicio: zHora, fim: zHora })).max(2),
        }),
      )
      .min(1)
      .max(7),
  }),
} as const satisfies Record<NomeFerramentaDono, z.ZodType>;

const ehNomeDeFerramentaDono = (nome: string): nome is NomeFerramentaDono =>
  (NOMES_TODAS_AS_FERRAMENTAS as readonly string[]).includes(nome);

/** Os nomes que o conjunto do momento aceita (o normal, ou o de preparação). */
const conjuntoDoMomento = (preparacao: boolean): readonly string[] =>
  preparacao ? NOMES_FERRAMENTAS_PREPARACAO : NOMES_FERRAMENTAS_DONO;

const ehNomeQuePrepara = (nome: NomeFerramentaDono): boolean =>
  (NOMES_QUE_PREPARAM as readonly string[]).includes(nome);

// ---------------------------------------------------------------------------------------------
// Execução
// ---------------------------------------------------------------------------------------------

/** A vez do turno acabou (outro processo a pegou ou ela venceu): o turno inteiro para, sem gravar. */
export class VezPerdidaNoTurnoDono extends Error {
  constructor() {
    super("vez_perdida");
    this.name = "VezPerdidaNoTurnoDono";
  }
}

/** `vez_perdida` vem como erro (`ErroModoDono`) ou como recusa de `preparar*`: trata-se pelo código. */
export function ehVezPerdidaDono(erro: unknown): boolean {
  return (
    erro instanceof VezPerdidaNoTurnoDono ||
    (erro instanceof ErroModoDono && erro.codigo === "vez_perdida")
  );
}

export interface LogFerramentasDono {
  /** Só tipo e código; nunca texto da conversa, entrada de ferramenta ou bloco do modelo. */
  readonly error: (campos: Record<string, string | number | boolean>, msg: string) => void;
}

/** O que o laço deixa disponível para as ferramentas durante o turno. */
export interface AmbienteFerramentasDono {
  /** Montado pelo backend a partir da conversa; nenhuma ferramenta recebe nada disso do modelo. */
  readonly ctx: ContextoDono;
  readonly vez: VezDono;
  readonly acoes: ModoDonoAcoes;
  /** As mensagens do dono deste turno (as pendentes): só o backend as conhece (R18). */
  readonly mensagensDoDono: readonly string[];
  /** Conjunto de preparação (ausente = normal). Ferramenta do outro conjunto dá `ferramenta_desconhecida`. */
  readonly preparacao?: boolean;
  /**
   * As mensagens que valem para o preço de `preparar_servicos_iniciais` (a janela; ausente = as do
   * turno, `mensagensDoDono`).
   */
  readonly mensagensDaJanela?: readonly string[];
  readonly log: LogFerramentasDono;
  /** Sobe a conversa para o modelo de reforço (M2), se a estratégia e o estado deixam. */
  readonly pedirReforco: () => Promise<"subiu" | "ja_em_reforco" | "nao_disponivel">;
  /** Estado do turno que as ferramentas leem e escrevem. */
  readonly turno: {
    /** Já preparou uma ação neste turno (a segunda é recusada). */
    preparou: boolean;
    /** O resumo escrito pelo sistema da ação preparada (o laço o entrega e encerra o turno). */
    resumo: string | null;
    /** Uma `preparar_` deste turno ficou sem resumo e fora da fila: o laço avisa depois do resumo (D80). */
    pedidoDeFora?: boolean;
    /** Os pedidos que vêm depois da `preparar_` que está sendo tentada (D74); o laço os monta. */
    fila?: FilaDaAcao;
  };
}

export interface ResultadoFerramentaDono {
  /** Texto do `tool_result` (JSON). Nunca leva detalhe interno. */
  readonly conteudo: string;
  /** `is_error`: a recusa conta para o gatilho das 2 recusas seguidas (M2). */
  readonly erro: boolean;
  /**
   * Só na recusa `nada_muda`: a frase que o sistema diz ao dono quando a fila acaba sem resumo (acerto 5).
   * Campo próprio: não vai no `conteudo`, o modelo não a recebe, e ninguém a tira da `orientacao`.
   */
  readonly fraseNadaMuda?: string;
}

const ok = (dados: Record<string, unknown>): ResultadoFerramentaDono => ({
  conteudo: JSON.stringify(dados),
  erro: false,
});

const recusa = (codigoDaRecusa: string, orientacao?: string): ResultadoFerramentaDono => ({
  conteudo: JSON.stringify(
    orientacao === undefined ? { erro: codigoDaRecusa } : { erro: codigoDaRecusa, orientacao },
  ),
  erro: true,
});

/** `nada_muda`: o `conteudo` é o de sempre; a frase vai no campo próprio (acerto 5). */
const recusaNadaMuda = (orientacao: string, frase: string): ResultadoFerramentaDono => ({
  ...recusa("nada_muda", orientacao),
  fraseNadaMuda: frase,
});

const LISTE_DE_NOVO =
  "Liste de novo (ver_agenda, ver_servicos_e_equipe, ver_pendencias ou ver_configuracao) e use só os códigos mostrados nesta conversa.";

/** Cada motivo de recusa dos módulos de dados vira um código fixo e uma orientação simples. */
const RECUSAS: Readonly<
  Record<Exclude<MotivoRecusaDono, "vez_perdida">, readonly [string, string]>
> = {
  contexto_invalido: [
    "contexto_invalido",
    "Não consegui usar esta conversa. Diga ao dono para usar o painel.",
  ],
  codigo_desconhecido: ["codigo_desconhecido", LISTE_DE_NOVO],
  // Código de outro tipo e inexistente dão a MESMA recusa (nada a descobrir por tentativa).
  codigo_de_outro_tipo: ["codigo_desconhecido", LISTE_DE_NOVO],
  codigos_esgotados: [
    "codigos_esgotados",
    "Há itens demais nesta conversa. Diga ao dono para usar o painel.",
  ],
  dado_invalido: [
    "dado_invalido",
    "Confira o dia (AAAA-MM-DD), a hora (HH:MM) e os textos, e tente de novo.",
  ],
  alvo_nao_encontrado: ["nao_encontrado", `Esse item não existe mais. ${LISTE_DE_NOVO}`],
  alvo_ja_decidido: ["ja_decidido", `Esse item já foi decidido. ${LISTE_DE_NOVO}`],
  aguardando_pagamento: [
    "aguardando_pagamento",
    "Essa reserva ainda aguarda o pagamento. Se não for paga, o horário se libera sozinho em alguns minutos; para cancelar já, use o painel.",
  ],
  alvo_ja_comecou: [
    "ja_comecou",
    "O atendimento já começou: não dá para mudar por aqui. Diga isso ao dono.",
  ],
  bloqueio_duracao: [
    "bloqueio_duracao",
    "O bloqueio precisa durar de 5 minutos a 62 dias. Confira as horas com o dono.",
  ],
  horario_indisponivel: [
    "horario_indisponivel",
    "Esse horário não está livre. Use ver_horarios_livres e ofereça outro ao dono.",
  ],
  profissional_inativo: ["profissional_inativo", "Esse profissional está desativado."],
  servico_inativo: ["servico_inativo", "Esse serviço está desativado."],
  profissional_nao_faz_servico: [
    "profissional_nao_faz_servico",
    "Esse profissional não faz esse serviço. Veja quem faz em ver_servicos_e_equipe.",
  ],
  valor_invalido: [
    "valor_invalido",
    "O valor precisa ser maior que zero e ir até R$ 1.000.000,00.",
  ],
  validade_invalida: ["validade_invalida", "A validade vai de 1 a 90 dias."],
  conversa_ja_liberada: ["conversa_ja_liberada", `Essa conversa já foi liberada. ${LISTE_DE_NOVO}`],
  acao_em_execucao: [
    "acao_em_execucao",
    "Uma ação anterior ainda está sendo gravada. Diga ao dono para esperar um instante e conferir.",
  ],
};

function recusaDoMotivo(motivo: MotivoRecusaDono): ResultadoFerramentaDono {
  if (motivo === "vez_perdida") {
    throw new VezPerdidaNoTurnoDono();
  }
  const [c, orientacao] = RECUSAS[motivo];
  return recusa(c, orientacao);
}

/** O que o modelo faz quando o valor não passa: sempre pedir ao dono, nunca chutar (R18). */
const ORIENTACAO_DO_VALOR: Readonly<Record<MotivoValorDoDono, string>> = {
  valor_nao_escrito:
    "O dono não escreveu esse valor. Peça ao dono para escrever o valor, por exemplo 350,00.",
  valor_ilegivel: "Não entendi o valor. Peça ao dono para escrever assim: 350,00.",
  valor_zero:
    "O valor precisa ser maior que zero. Se for de graça, combine com o cliente sem aprovar um valor.",
  valor_alto: "O valor passa de R$ 1.000.000,00. Peça ao dono para conferir.",
};

/** Só tipo e código: a mensagem do erro e a entrada nunca vão ao log. `VezPerdidaNoTurnoDono` sobe. */
function recusaDoErro(
  amb: AmbienteFerramentasDono,
  nome: string,
  erro: unknown,
): ResultadoFerramentaDono {
  if (ehVezPerdidaDono(erro)) {
    throw new VezPerdidaNoTurnoDono();
  }
  amb.log.error(
    {
      ferramenta: nome,
      tipo: erro instanceof Error ? erro.name : "desconhecido",
      codigo: erro instanceof ErroModoDono ? erro.codigo : "inesperado",
    },
    "ferramenta do dono falhou",
  );
  return recusa("erro_interno");
}

/**
 * A recusa é `nada_muda` (o que o dono pediu já está como ele quer). Lê o código do resultado, nunca a
 * frase. Uma recusa que não é `nada_muda` continua sendo recusa.
 */
export function ehRecusaNadaMuda(resultado: ResultadoFerramentaDono): boolean {
  if (!resultado.erro) {
    return false;
  }
  return (JSON.parse(resultado.conteudo) as { erro?: unknown }).erro === "nada_muda";
}

/** Executa uma chamada de ferramenta. Nunca lança, exceto `VezPerdidaNoTurnoDono`. */
export async function executarFerramentaDono(
  amb: AmbienteFerramentasDono,
  nome: string,
  entradaBruta: unknown,
): Promise<ResultadoFerramentaDono> {
  if (!ehNomeDeFerramentaDono(nome) || !conjuntoDoMomento(amb.preparacao === true).includes(nome)) {
    return recusa("ferramenta_desconhecida");
  }
  const lida = ESQUEMAS[nome].safeParse(entradaBruta);
  if (!lida.success) {
    return recusa("entrada_invalida", "Confira os campos da ferramenta e tente de novo.");
  }
  // Uma ação por turno: a segunda `preparar_*` nem chega ao banco (não descarta a primeira).
  if (ehNomeQuePrepara(nome) && amb.turno.preparou) {
    amb.turno.pedidoDeFora = true;
    return recusa("um_pedido_por_vez", TEXTO_UM_PEDIDO_POR_VEZ);
  }
  try {
    return await executar(amb, nome, lida.data as Record<string, unknown>);
  } catch (erro) {
    return recusaDoErro(amb, nome, erro);
  }
}

/** Um campo opcional só entra no objeto quando existe (`exactOptionalPropertyTypes`). */
function comOpcional<K extends string, V>(chave: K, valor: V | undefined): { [P in K]?: V } {
  return (valor === undefined ? {} : { [chave]: valor }) as { [P in K]?: V };
}

/**
 * Um item da agenda na saída da ferramenta. Só `aguardandoPagamento` é traduzido para
 * `aguardando_pagamento`; `pago` e `pagamento` já saem com o nome da saída.
 */
function saidaDoItemDeAgenda(item: ItemDeAgenda): Record<string, unknown> {
  const { aguardandoPagamento, ...resto } = item;
  return aguardandoPagamento === true ? { ...resto, aguardando_pagamento: true } : resto;
}

/** O resultado de uma consulta: `ok: false` vira recusa; `ok: true` devolve os dados sem o `ok`. */
function daConsulta(
  r: { readonly ok: boolean } & Record<string, unknown>,
): ResultadoFerramentaDono {
  if (r.ok) {
    const { ok: _ok, ...dados } = r;
    return ok(dados);
  }
  return recusaDoMotivo(r.motivo as MotivoRecusaDono);
}

async function executar(
  amb: AmbienteFerramentasDono,
  nome: NomeFerramentaDono,
  e: Record<string, unknown>,
): Promise<ResultadoFerramentaDono> {
  const { ctx, vez, acoes } = amb;
  const texto = (campo: string): string | undefined =>
    typeof e[campo] === "string" ? (e[campo] as string) : undefined;

  /** Resultado de um `preparar*`: dá certo, o laço entrega o resumo do SISTEMA e encerra o turno. */
  const preparado = (
    r:
      | { readonly ok: true; readonly tipo: string; readonly resumo: string }
      | { readonly ok: false; readonly motivo: MotivoRecusaDono },
  ): ResultadoFerramentaDono => {
    if (!r.ok) {
      return recusaDoMotivo(r.motivo);
    }
    amb.turno.preparou = true;
    amb.turno.resumo = r.resumo;
    return ok({
      preparado: true,
      tipo: r.tipo,
      resumo: r.resumo,
      vale_por_minutos: ACAO_VALIDADE_MINUTOS,
      proximo_passo:
        "O sistema mostra este resumo ao dono e espera o sim. Não escreva mais nada neste turno.",
    });
  };

  /** As ferramentas de configuração (PR C): o resultado delas vira o desta execução. */
  const deConfig = async (r: ResultadoDeConfig): Promise<ResultadoFerramentaDono> => {
    switch (r.tipo) {
      case "dados":
        return ok(r.dados);
      case "recusa":
        return r.frase === undefined
          ? recusa(r.codigo, r.orientacao)
          : recusaNadaMuda(r.orientacao, r.frase);
      case "motivo":
        return recusaDoMotivo(r.motivo);
      case "preparar":
        return preparado(await acoes.prepararMudanca(vez, r.entrada, amb.turno.fila));
    }
  };

  /** As ferramentas de respostas guardadas (PR C, etapa 1): a entrada pronta vai ao banco, com o "sim". */
  const deResposta = async (r: ResultadoDeResposta): Promise<ResultadoFerramentaDono> => {
    switch (r.tipo) {
      case "recusa":
        return r.frase === undefined
          ? recusa(r.codigo, r.orientacao)
          : recusaNadaMuda(r.orientacao, r.frase);
      case "motivo":
        return recusaDoMotivo(r.motivo);
      case "preparar_resposta":
        return preparado(await acoes.prepararGuardarResposta(vez, r.entrada, amb.turno.fila));
      case "preparar_mudanca":
        return preparado(await acoes.prepararMudanca(vez, r.entrada, amb.turno.fila));
    }
  };

  switch (nome) {
    case "preparar_preco":
    case "preparar_servico_novo":
    case "preparar_servico":
    case "preparar_horario":
    case "preparar_desconto":
    case "preparar_informacao":
    case "preparar_atendente":
    case "preparar_equipe":
    case "preparar_perguntas_orcamento":
    case "preparar_ligacao":
    case "preparar_servicos_iniciais":
    case "preparar_semana":
      return deConfig(await executarFerramentaDeConfig(amb, nome, e));

    case "ver_configuracao":
      // As respostas guardadas vêm do banco de respostas, não da configuração (PR C, etapa 1).
      if (e.assunto === "respostas") {
        return daConsulta(await acoes.verRespostas(ctx));
      }
      return deConfig(await executarFerramentaDeConfig(amb, nome, e));

    case "preparar_resposta":
    case "preparar_mudar_resposta":
      return deResposta(await executarFerramentaDeResposta(acoes, ctx, nome, e));

    case "ver_agenda": {
      const r = await acoes.verAgenda(ctx, String(e.dia), texto("profissional"));
      return daConsulta(r.ok ? { ...r, itens: r.itens.map(saidaDoItemDeAgenda) } : r);
    }

    case "ver_horarios_livres":
      return daConsulta(
        await acoes.verHorariosLivres(ctx, String(e.dia), texto("profissional"), texto("servico")),
      );

    case "ver_servicos_e_equipe":
      return daConsulta(await acoes.verServicosEEquipe(ctx));

    case "ver_pendencias":
      return daConsulta(await acoes.verPendencias(ctx));

    case "resumo_do_dia": {
      const r = await acoes.resumoDoDia(ctx, texto("dia"));
      return daConsulta(r.ok ? { ...r, proximos: r.proximos.map(saidaDoItemDeAgenda) } : r);
    }

    case "preparar_bloqueio": {
      const diaInteiro = e.dia_inteiro === true;
      const inicio = texto("hora_inicio");
      const fim = texto("hora_fim");
      if (diaInteiro && (inicio !== undefined || fim !== undefined)) {
        return recusa("dia_inteiro_com_horas", "Use dia_inteiro OU as horas, não os dois.");
      }
      if (!diaInteiro && (inicio === undefined || fim === undefined)) {
        return recusa("faltam_horas", "Informe hora_inicio e hora_fim, ou use dia_inteiro.");
      }
      // Sem profissional: só vale se houver um único profissional ativo (uma agenda por pedido).
      let profissional = texto("profissional");
      if (profissional === undefined) {
        const equipe = await acoes.verServicosEEquipe(ctx);
        if (!equipe.ok) {
          return recusaDoMotivo(equipe.motivo);
        }
        const unico = equipe.profissionais.length === 1 ? equipe.profissionais[0] : undefined;
        if (unico === undefined) {
          return recusa(
            equipe.profissionais.length === 0 ? "sem_profissional" : "profissional_obrigatorio",
            "Há mais de um profissional (ou nenhum): pergunte ao dono de quem é a agenda. Um profissional por pedido.",
          );
        }
        profissional = unico.codigo;
      }
      return preparado(
        await acoes.prepararBloqueio(
          vez,
          {
            profissional,
            dia: String(e.dia),
            inicio: diaInteiro ? "00:00" : (inicio ?? ""),
            fim: diaInteiro ? "23:59" : (fim ?? ""),
            titulo: texto("titulo") ?? null,
          },
          amb.turno.fila,
        ),
      );
    }

    case "preparar_desbloqueio":
      return preparado(
        await acoes.prepararDesbloqueio(vez, { bloqueio: String(e.bloqueio) }, amb.turno.fila),
      );

    case "preparar_marcacao":
      return preparado(
        await acoes.prepararMarcacao(
          vez,
          {
            profissional: String(e.profissional),
            servico: String(e.servico),
            dia: String(e.dia),
            hora: String(e.hora),
            clienteNome: String(e.nome_cliente),
          },
          amb.turno.fila,
        ),
      );

    case "preparar_remarcacao":
      return preparado(
        await acoes.prepararRemarcacao(
          vez,
          {
            agendamento: String(e.agendamento),
            dia: String(e.dia),
            hora: String(e.hora),
            ...comOpcional("profissional", texto("profissional")),
          },
          amb.turno.fila,
        ),
      );

    case "preparar_cancelamento":
      return preparado(
        await acoes.prepararCancelamento(
          vez,
          {
            agendamento: String(e.agendamento),
            motivo: texto("motivo") ?? null,
          },
          amb.turno.fila,
        ),
      );

    case "preparar_aprovacao": {
      // R18: o valor é o que o DONO escreveu neste turno; o modelo só o copia.
      const valor = conferirValorDoDono(String(e.valor_escrito_pelo_dono), amb.mensagensDoDono);
      if (!valor.ok) {
        return recusa(valor.motivo, ORIENTACAO_DO_VALOR[valor.motivo]);
      }
      const validade = typeof e.validade_dias === "number" ? e.validade_dias : undefined;
      return preparado(
        await acoes.prepararAprovacao(
          vez,
          {
            orcamento: String(e.orcamento),
            valorCentavos: valor.centavos,
            ...comOpcional("validadeDias", validade),
          },
          amb.turno.fila,
        ),
      );
    }

    case "preparar_recusa":
      return preparado(
        await acoes.prepararRecusa(
          vez,
          {
            orcamento: String(e.orcamento),
            motivo: texto("motivo") ?? null,
          },
          amb.turno.fila,
        ),
      );

    case "preparar_liberacao":
      return preparado(
        await acoes.prepararLiberacao(vez, { conversa: String(e.conversa) }, amb.turno.fila),
      );

    case "pedir_reforco": {
      const r = await amb.pedirReforco();
      return ok({
        situacao: r,
        ...(r === "subiu"
          ? {
              observacao:
                "Um modelo mais forte vai atender daqui para a frente. Continue o pedido.",
            }
          : {}),
      });
    }
  }
}
