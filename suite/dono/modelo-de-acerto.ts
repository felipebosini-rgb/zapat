/**
 * O modelo falso que faz o CAMINHO CERTO de cada roteiro do dono (um por nome). Só serve para provar
 * que as verificações deixam passar uma conversa correta (DC-S8) e para os testes de reprovação.
 * Não entra na suíte real: lá o modelo é o da API. Os códigos curtos vêm do próprio laço (`cod`), e
 * por isso cada passo que os usa é uma função, lida só quando o modelo é chamado.
 */
import { ferramenta, type Passo, texto } from "../../test/ajudantes/modelo-falso.ts";
import type { ContextoModeloDono } from "./executor-dono.ts";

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
};
