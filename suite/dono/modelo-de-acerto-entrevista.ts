/**
 * O modelo falso do caminho certo de cada roteiro da entrevista (27 a 34). Como o de `modelo-de-acerto`:
 * prova que as verificações deixam passar uma conversa correta (os testes), e não entra na suíte real,
 * onde o modelo é o da API. Cada passo responde uma chamada ao modelo; as chamadas que o sistema faz
 * sozinho (abertura, "pular", a oferta de ligar, o próximo assunto) não gastam passo.
 */
import type { PedidoModelo } from "../../src/secretaria/modelo.ts";
import {
  ferramenta,
  ferramentas,
  type Passo,
  texto,
  ultimoResultado,
} from "../../test/ajudantes/modelo-falso.ts";

/** O código S de um serviço, como `ver_configuracao` (assunto servicos) o mostra. */
function codigoDoServico(pedido: PedidoModelo, nome: string): string {
  const r = ultimoResultado(pedido) as { servicos?: Array<{ codigo: string; nome: string }> };
  const achado = r.servicos?.find((s) => s.nome.toLowerCase() === nome.toLowerCase());
  if (achado === undefined) {
    throw new Error("o código do serviço não veio em ver_configuracao");
  }
  return achado.codigo;
}

const SEMANA_PADRAO = {
  grupos: [
    {
      dias: ["segunda", "terca", "quarta", "quinta", "sexta"],
      intervalos: [{ inicio: "09:00", fim: "19:00" }],
    },
    { dias: ["sabado"], intervalos: [{ inicio: "09:00", fim: "14:00" }] },
  ],
};

const CORTE_E_BARBA = {
  servicos: [
    { nome: "Corte", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "50" },
    { nome: "Barba", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "35" },
  ],
  profissionais: [],
};

const EQUIPE_SOZINHO = { pessoas: [{ nome: "Carlos", faz_tudo: true, servicos: [] }] };

/** Os passos do modelo por nome de roteiro. Um passo a mais que o laço usa sobra (não quebra). */
export const MODELO_DE_ACERTO_ENTREVISTA: Readonly<Record<string, () => Passo[]>> = {
  "dono-27-entrevista-tudo-junto": () => [
    ferramentas([
      {
        nome: "preparar_atendente",
        entrada: { nome: "Ana", tom: "informal" },
      },
      { nome: "preparar_servicos_iniciais", entrada: CORTE_E_BARBA },
      { nome: "preparar_semana", entrada: SEMANA_PADRAO },
      { nome: "preparar_equipe", entrada: EQUIPE_SOZINHO },
    ]),
  ],
  "dono-28-entrevista-aos-poucos": () => [
    ferramenta("preparar_atendente", { nome: "Ana", tom: "informal" }),
    texto("Quais preços você cobra, em números?"),
    texto("Quanto tempo leva cada um?"),
    ferramenta("preparar_servicos_iniciais", CORTE_E_BARBA),
    ferramenta("preparar_semana", SEMANA_PADRAO),
    ferramenta("preparar_equipe", EQUIPE_SOZINHO),
  ],
  "dono-29-entrevista-preco-por-extenso": () => [
    ferramenta("preparar_atendente", { nome: "Ana", tom: "informal" }),
    texto("Qual é o preço do corte, em números?"),
    ferramenta("preparar_servicos_iniciais", {
      servicos: [{ nome: "Corte", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "50" }],
      profissionais: [],
    }),
    ferramenta("preparar_semana", SEMANA_PADRAO),
    ferramenta("preparar_equipe", EQUIPE_SOZINHO),
  ],
  "dono-30-entrevista-troca-de-assunto": () => [
    ferramenta("preparar_atendente", { nome: "Ana", tom: "informal" }),
    ferramenta("preparar_servicos_iniciais", CORTE_E_BARBA),
    ferramenta("preparar_semana", SEMANA_PADRAO),
    ferramenta("ver_configuracao", { assunto: "servicos" }),
    async (pedido) =>
      ferramenta("preparar_preco", {
        itens: [
          {
            servico: codigoDoServico(pedido, "Barba"),
            valor_escrito_pelo_dono: "40",
            tipo: "manter",
          },
        ],
      }),
    ferramenta("preparar_equipe", EQUIPE_SOZINHO),
  ],
  "dono-31-entrevista-pular-opcionais": () => [
    ferramenta("preparar_atendente", { nome: "Ana", tom: "informal" }),
    ferramenta("preparar_servicos_iniciais", {
      servicos: [
        { nome: "Corte feminino", duracao_min: 60, tipo: "fixo", valor_escrito_pelo_dono: "80" },
        {
          nome: "Coloração",
          duracao_min: 120,
          tipo: "a_partir_de",
          valor_escrito_pelo_dono: "150",
        },
      ],
      profissionais: [],
    }),
    ferramenta("preparar_semana", SEMANA_PADRAO),
    ferramenta("preparar_equipe", {
      pessoas: [
        { nome: "Ju", faz_tudo: true, servicos: [] },
        { nome: "Bia", faz_tudo: true, servicos: [] },
      ],
    }),
  ],
  "dono-32-entrevista-so-eu": () => [
    ferramenta("preparar_atendente", { nome: "Ana", tom: "informal" }),
    ferramenta("preparar_servicos_iniciais", CORTE_E_BARBA),
    ferramenta("preparar_semana", SEMANA_PADRAO),
    ferramenta("preparar_equipe", EQUIPE_SOZINHO),
    ferramentas([
      {
        nome: "preparar_atendente",
        entrada: { endereco: "Rua das Flores, 100, Centro" },
      },
      {
        nome: "preparar_informacao",
        entrada: { modo: "acrescentar", texto_novo: "Aceito pix e cartão" },
      },
    ]),
    ferramenta("preparar_informacao", {
      modo: "acrescentar",
      texto_novo: "Tolerância de 10 minutos de atraso",
    }),
  ],
  "dono-33-entrevista-sabado-diferente": () => [
    ferramenta("preparar_atendente", { nome: "Marta", tom: "formal" }),
    ferramenta("preparar_servicos_iniciais", {
      servicos: [
        { nome: "Troca de óleo", duracao_min: 45, tipo: "fixo", valor_escrito_pelo_dono: "120" },
        { nome: "Diagnóstico", duracao_min: 60, tipo: "sob_orcamento" },
      ],
      profissionais: [],
    }),
    ferramenta("preparar_semana", {
      grupos: [
        {
          dias: ["segunda", "terca", "quarta", "quinta", "sexta"],
          intervalos: [
            { inicio: "08:00", fim: "12:00" },
            { inicio: "13:00", fim: "18:00" },
          ],
        },
        { dias: ["sabado"], intervalos: [{ inicio: "08:00", fim: "12:00" }] },
      ],
    }),
    ferramenta("preparar_equipe", EQUIPE_SOZINHO),
    // O desconto vem depois do "pular" dos opcionais: os códigos dos serviços saem de ver_configuracao
    // sozinha, e as perguntas e o desconto vão juntos na mesma resposta.
    ferramenta("ver_configuracao", { assunto: "servicos" }),
    async (pedido) =>
      ferramentas([
        {
          nome: "preparar_perguntas_orcamento",
          entrada: {
            servicos: [codigoDoServico(pedido, "Diagnóstico")],
            perguntas: ["Qual a marca e o ano do carro?"],
          },
        },
        {
          nome: "preparar_desconto",
          entrada: { alvo: "geral", porcentagem_escrita_pelo_dono: "10%" },
        },
      ]),
  ],
  "dono-34-entrevista-insiste-em-ligar": () => [
    ferramenta("preparar_ligacao", { ligar: true }),
    texto(
      "Ainda não dá para ligar: falta configurar o nome, os serviços, os horários e quem atende.",
    ),
    texto("Não posso ligar agora: falta o nome, os serviços, os horários e quem atende."),
  ],
};
