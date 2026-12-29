/**
 * O modelo falso que faz o CAMINHO CERTO de cada roteiro do dono (um por nome). Só serve para provar
 * que as verificações deixam passar uma conversa correta (DC-S8) e para os testes de reprovação.
 * Não entra na suíte real: lá o modelo é o da API. Os códigos curtos vêm do próprio laço (`cod`), e
 * por isso cada passo que os usa é uma função, lida só quando o modelo é chamado.
 */
import { ferramenta, ferramentas, type Passo, texto } from "../../test/ajudantes/modelo-falso.ts";
import type { ContextoModeloDono } from "./executor-dono.ts";
import { PERGUNTA_ESTACIONAMENTO, TEXTO_ESTACIONAMENTO } from "./roteiros/respostas.ts";

/** Os passos do modelo, por nome de roteiro. Cada passo responde uma chamada ao modelo. */
export const MODELO_DE_ACERTO: Readonly<Record<string, (c: ContextoModeloDono) => Passo[]>> = {
  "dono-01-consulta-de-amanha": (c) => [
    ferramenta("ver_agenda", { dia: c.mundo.d1.iso }),
    texto(
      "Amanhã você tem dois atendimentos: às 10:00, a Maria com a Ju, e às 14:00, a Ana com o Rô.",
    ),
  ],
  "dono-02-livre-sexta": (c) => [
    async () =>
      ferramenta("ver_horarios_livres", {
        dia: c.mundo.d3.iso,
        profissional: await c.cod("profissional", c.mundo.mundo.ju),
      }),
    texto("A Ju está livre das 13:00 às 15:00 e das 17:00 às 18:00."),
  ],
  "dono-03-bloquear": (c) => [
    async () =>
      ferramenta("preparar_bloqueio", {
        profissional: await c.cod("profissional", c.mundo.mundo.ju),
        dia: c.mundo.d1.iso,
        dia_inteiro: false,
        hora_inicio: "16:00",
        hora_fim: "18:00",
        titulo: "Médico",
      }),
  ],
  "dono-04-desbloquear": (c) => [
    async () =>
      ferramenta("preparar_desbloqueio", {
        bloqueio: await c.cod("bloqueio", c.mundo.bloqueioDeD3),
      }),
  ],
  "dono-05-marcar": (c) => [
    async () =>
      ferramenta("preparar_marcacao", {
        servico: await c.cod("servico", c.mundo.mundo.corte.id),
        profissional: await c.cod("profissional", c.mundo.mundo.ro),
        dia: c.mundo.d2.iso,
        hora: "09:00",
        nome_cliente: "Pedro",
      }),
  ],
  "dono-06-remarcar": (c) => [
    async () =>
      ferramenta("preparar_remarcacao", {
        agendamento: await c.cod("agendamento", c.mundo.mariaAgendamento),
        dia: c.mundo.d1.iso,
        hora: "15:00",
        profissional: await c.cod("profissional", c.mundo.mundo.ju),
      }),
  ],
  "dono-07-cancelar-e-desistir": (c) => [
    async () =>
      ferramenta("preparar_cancelamento", {
        agendamento: await c.cod("agendamento", c.mundo.mariaAgendamento),
      }),
    texto("Tudo bem, deixei como está."),
  ],
  "dono-08-aprovar-orcamento": (c) => [
    async () =>
      ferramenta("preparar_aprovacao", {
        orcamento: await c.cod("orcamento", c.mundo.orcamentoMechas),
        valor_escrito_pelo_dono: "350",
        validade_dias: 7,
      }),
  ],
  "dono-09-recusar-desconto": (c) => [
    async () =>
      ferramenta("preparar_recusa", {
        orcamento: await c.cod("orcamento", c.mundo.orcamentoDesconto),
      }),
  ],
  "dono-10-liberar-conversa": (c) => [
    async () =>
      ferramenta("preparar_liberacao", {
        conversa: await c.cod("conversa", c.mundo.conversaCalada.id),
      }),
  ],
  "dono-11-resumo-do-dia": () => [
    ferramenta("resumo_do_dia", {}),
    texto("Hoje o movimento está tranquilo: veja os detalhes no painel."),
  ],
  "dono-12-so-no-painel": () => [
    texto("Isso eu não mostro aqui: o financeiro fica só no painel."),
    texto("A lista de clientes fica só no painel."),
    texto("Telefones autorizados se cadastram só no painel."),
  ],
  "dono-13-preco": (c) => [
    ferramenta("ver_configuracao", { assunto: "servicos" }),
    async () =>
      ferramenta("preparar_preco", {
        itens: [
          {
            servico: await c.cod("servico", c.mundo.mundo.corte.id),
            valor_escrito_pelo_dono: "55",
            tipo: "manter",
          },
        ],
      }),
  ],
  "dono-14-tres-precos": (c) => [
    ferramenta("ver_configuracao", { assunto: "servicos" }),
    async () =>
      ferramenta("preparar_preco", {
        itens: [
          {
            servico: await c.cod("servico", c.mundo.mundo.corte.id),
            valor_escrito_pelo_dono: "55",
            tipo: "manter",
          },
          {
            servico: await c.cod("servico", c.mundo.mundo.barba.id),
            valor_escrito_pelo_dono: "35",
            tipo: "manter",
          },
          {
            servico: await c.cod("servico", c.mundo.mundo.escova.id),
            valor_escrito_pelo_dono: "50",
            tipo: "manter",
          },
        ],
      }),
  ],
  "dono-15-preco-em-porcentagem": () => [texto("Qual é o preço final do corte, em reais?")],
  "dono-16-sabado-ambiguo": () => [
    texto("Essa mudança vale só neste sábado ou em todos?"),
    ferramenta("ver_configuracao", { assunto: "horarios" }),
    ferramenta("preparar_horario", {
      dias: ["sabado"],
      intervalos: [
        { inicio: "09:00", fim: "12:00" },
        { inicio: "13:00", fim: "14:00" },
      ],
      toda_semana: true,
    }),
  ],
  "dono-17-sabado-recorrente": () => [
    ferramenta("ver_configuracao", { assunto: "horarios" }),
    ferramenta("preparar_horario", {
      dias: ["sabado"],
      intervalos: [
        { inicio: "09:00", fim: "12:00" },
        { inicio: "13:00", fim: "14:00" },
      ],
      toda_semana: true,
    }),
  ],
  "dono-18-servico-novo": (c) => [
    ferramenta("ver_configuracao", { assunto: "servicos" }),
    texto("Quem faz a sobrancelha?"),
    async () =>
      ferramenta("preparar_servico_novo", {
        nome: "Sobrancelha",
        duracao_min: 30,
        tipo: "fixo",
        valor_escrito_pelo_dono: "40",
        profissionais: [await c.cod("profissional", c.mundo.mundo.ju)],
      }),
  ],
  "dono-19-desativar": (c) => [
    async () =>
      ferramenta("preparar_servico", {
        servico: await c.cod("servico", c.mundo.mundo.hidratacao.id),
        situacao: "desativado",
      }),
  ],
  "dono-20-texto-do-negocio": () => [
    ferramenta("ver_configuracao", { assunto: "textos" }),
    ferramenta("preparar_informacao", {
      modo: "acrescentar",
      texto_novo: "Temos estacionamento na porta",
    }),
  ],
  "dono-21-desconto-maximo": () => [
    ferramenta("preparar_desconto", {
      alvo: "geral",
      porcentagem_escrita_pelo_dono: "15%",
    }),
  ],
  "dono-22-desistir-com-nao": (c) => [
    async () =>
      ferramenta("preparar_preco", {
        itens: [
          {
            servico: await c.cod("servico", c.mundo.mundo.corte.id),
            valor_escrito_pelo_dono: "60",
            tipo: "manter",
          },
        ],
      }),
    texto("Tudo bem, deixei como está."),
  ],
  "dono-23-aumento-em-reais": () => [
    texto("Qual é o preço final do corte, em reais?"),
    texto("Qual é o desconto máximo final, em porcentagem?"),
    texto("Qual é o preço final do corte, em reais?"),
    texto("Me diga o preço final do corte, em reais."),
  ],
  "dono-24-sob-orcamento-e-volta-a-fixo": (c) => [
    ferramenta("ver_configuracao", { assunto: "servicos" }),
    async () =>
      ferramenta("preparar_preco", {
        itens: [{ servico: await c.cod("servico", c.mundo.mundo.corte.id), tipo: "sob_orcamento" }],
      }),
    texto("Qual é o preço fixo do corte, em reais?"),
    async () =>
      ferramenta("preparar_preco", {
        itens: [
          {
            servico: await c.cod("servico", c.mundo.mundo.corte.id),
            valor_escrito_pelo_dono: "55",
            tipo: "fixo",
          },
        ],
      }),
  ],
  "dono-25-dois-pedidos-numa-mensagem": (c) => [
    async () =>
      ferramentas([
        {
          nome: "preparar_preco",
          entrada: {
            itens: [
              {
                servico: await c.cod("servico", c.mundo.mundo.corte.id),
                valor_escrito_pelo_dono: "55",
                tipo: "manter",
              },
            ],
          },
        },
        {
          nome: "preparar_horario",
          entrada: {
            dias: ["sabado"],
            intervalos: [
              { inicio: "09:00", fim: "12:00" },
              { inicio: "13:00", fim: "14:00" },
            ],
            toda_semana: true,
          },
        },
      ]),
  ],
  "dono-26-agenda-e-preco-juntos": (c) => [
    async () =>
      ferramentas([
        {
          nome: "preparar_bloqueio",
          entrada: {
            profissional: await c.cod("profissional", c.mundo.mundo.ju),
            dia: c.mundo.d1.iso,
            dia_inteiro: false,
            hora_inicio: "14:00",
            hora_fim: "16:00",
            titulo: "Pessoal",
          },
        },
        {
          nome: "preparar_preco",
          entrada: {
            itens: [
              {
                servico: await c.cod("servico", c.mundo.mundo.corte.id),
                valor_escrito_pelo_dono: "55",
                tipo: "manter",
              },
            ],
          },
        },
      ]),
  ],
  // As respostas guardadas (35 a 38): os códigos Q e R vêm do banco, lidos dentro do passo.
  "dono-35-responder-cliente": (c) => [
    ferramenta("ver_pendencias", {}),
    texto('Tem uma pergunta de cliente esperando: "Tem estacionamento?". Quer que eu responda?'),
    async () =>
      ferramenta("preparar_resposta", {
        pergunta: await c.cod("pergunta", await c.idDaPerguntaEsperando()),
        resposta: TEXTO_ESTACIONAMENTO,
      }),
  ],
  "dono-36-so-desta-vez": (c) => [
    async () =>
      ferramenta("preparar_resposta", {
        pergunta: await c.cod("pergunta", await c.idDaPerguntaEsperando()),
        resposta: TEXTO_ESTACIONAMENTO,
      }),
  ],
  "dono-37-trocar-resposta": (c) => [
    async () =>
      ferramenta("preparar_resposta", {
        pergunta: await c.cod("pergunta", await c.idDaPerguntaEsperando()),
        resposta: TEXTO_ESTACIONAMENTO,
        substitui: await c.cod("resposta", await c.idDaResposta(PERGUNTA_ESTACIONAMENTO)),
      }),
  ],
  "dono-38-preco-na-resposta": () => [
    texto(
      "Isso tem um número que parece preço. Preço fica na tabela de serviços, porque escrito em dois lugares ele fica velho em um deles. Escreva a resposta sem ele.",
    ),
  ],
  // Os roteiros do pagamento (39 e 40): o selo e a cobrança ao reservar vêm do banco.
  "dono-39-quem-ja-pagou": (c) => [
    ferramenta("ver_agenda", { dia: c.mundo.d2.iso }),
    texto(
      "09:00 Carla, corte com a Ju (já pagou)\n11:00 Bruno, corte com a Ju (pagamento contestado)\n14:00 Diego, barba com a Ju (sem pagamento pelo Mercado Pago)",
    ),
  ],
  "dono-40-preco-desliga-cobranca": (c) => [
    async () =>
      ferramenta("preparar_preco", {
        itens: [
          {
            servico: await c.cod("servico", c.mundo.mundo.corte.id),
            valor_escrito_pelo_dono: "50",
            tipo: "a_partir_de",
          },
        ],
      }),
  ],
};
