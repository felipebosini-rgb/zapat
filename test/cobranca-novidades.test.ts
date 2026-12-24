import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { obterCofre } from "../src/db/chaves.ts";
import { criarRespostas } from "../src/db/respostas.ts";
import { criarSecretariaOrcamentos } from "../src/db/secretaria-orcamentos.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import { formatarReais } from "../src/dominio/dinheiro.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { AVISO_DO_LINK_ANTERIOR } from "../src/secretaria/laco.ts";
import type { PedidoModelo } from "../src/secretaria/modelo.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import {
  montarConversa,
  propostaDoPedido,
  roteiroDaReserva,
} from "./ajudantes/cobranca-conversa.ts";
import { ferramenta, texto, ultimoResultado } from "./ajudantes/modelo-falso.ts";
import {
  abrirConversaOrc,
  aprovarComoDono,
  contaDeDono,
  envelhecerOrcamento,
  semearPedido,
  semearServicoOrc,
  vencerPrazo,
} from "./ajudantes/orcamentos.ts";
import { mundoPagamento, semearOrcamentoAceito } from "./ajudantes/pagamento.ts";
import { ligarComChave, mpFalsoDeProducao } from "./ajudantes/pagamento-online.ts";
import { semearPergunta } from "./ajudantes/respostas.ts";
import { abrirConversa, secretariaDe, telefoneReal } from "./ajudantes/secretaria.ts";

/**
 * As novidades no turno seguinte à reserva (B1, PR C2, C2-9) e a proposta com desconto cujo
 * orçamento venceu depois de mostrada (C2-12). Banco de verdade, modelo falso e Mercado Pago falso.
 *
 * Conta de chamadas do modelo: cada `enviar` gasta um ou mais pedidos (uma chamada por passo que
 * o laço faz, incluindo a que vem depois de uma ferramenta). Por isso o corte entre turnos é
 * o tamanho de `pedidos` antes do último `enviar`, e não um índice fixo.
 */

let a: Ambiente;

beforeAll(async () => {
  a = await abrirAmbiente(8);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const DIA = diaDeHoje(5);
const HORA = "15:00";

/**
 * Empurra a decisão da pergunta `segundos` para trás, como se o tempo tivesse passado entre os turnos.
 * A entrega sai de novo enquanto estiver dentro da margem do corte (30 s): num teste que roda em
 * milissegundos, isso repetiria o que já saiu. Mesmo padrão de `envelhecerResposta`.
 */
async function envelhecerPergunta(
  empresa: EmpresaId,
  conta: ContaId,
  perguntaId: string,
  segundos: number,
): Promise<void> {
  await comoDonoAtor(a.dono, empresa, conta, async (c) => {
    await c.query(
      "ALTER TABLE public.perguntas_ao_dono DISABLE TRIGGER perguntas_ao_dono_1_valida",
    );
    await c.query(
      `UPDATE public.perguntas_ao_dono
          SET decidida_em = decidida_em - make_interval(secs => $2::int)
        WHERE id = $1`,
      [perguntaId, segundos],
    );
    await c.query("ALTER TABLE public.perguntas_ao_dono ENABLE TRIGGER perguntas_ao_dono_1_valida");
  });
}

/**
 * Quantos blocos de texto do usuário (o cliente e o sistema, não o que a secretária disse) contêm o
 * trecho, em todo o histórico que o modelo viu nesse pedido.
 */
function quantos(pedido: PedidoModelo | undefined, trecho: string): number {
  let n = 0;
  for (const mensagem of pedido?.mensagens ?? []) {
    if (mensagem.papel !== "user") {
      continue;
    }
    for (const bloco of mensagem.blocos) {
      if (bloco.type === "text" && typeof bloco.text === "string" && bloco.text.includes(trecho)) {
        n += 1;
      }
    }
  }
  return n;
}

describe("C2-9: novidade no turno da reserva sai no turno seguinte, uma vez", () => {
  it("resposta do dono dada no turno da reserva: não aparece nesse turno, sai no seguinte com o aviso do link, e não sai de novo", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const mp = mpFalsoDeProducao();
    await ligarComChave(a, mp, m.empresa);
    const s = secretariaDe(a);
    const respostas = criarRespostas({ comEmpresa: a.comEmpresa, cofre: obterCofre() });
    const conversa = await abrirConversa(s, m.empresa, {
      canal: "whatsapp",
      telefone: telefoneReal(1),
    });
    const dono = await contaDeDono(a, m.empresa);
    const perguntaId = await semearPergunta(
      a,
      { empresa: m.empresa, id: conversa.id },
      "Vocês aceitam cartão?",
    );
    const { turno1 } = roteiroDaReserva(m, DIA, { hora: HORA });
    const c = await montarConversa(
      a,
      m,
      [
        ...turno1,
        async (pedido) => {
          // O dono responde a pergunta enquanto o "sim" reserva.
          const r = await respostas.responderPeloPainel({
            empresaId: m.empresa,
            conta: dono,
            perguntaId,
            texto: "Aceitamos cartão de crédito.",
            perguntaGuardada: "Vocês aceitam cartão?",
            modo: "so_desta_vez",
            substitui: null,
          });
          expect(r.ok).toBe(true);
          return ferramenta("confirmar_agendamento", { proposta_id: propostaDoPedido(pedido) });
        },
        // A secretária diz a resposta no turno seguinte: depois disso ela não volta a sair.
        texto("Sim, aceitamos cartão de crédito. Pague pelo link."),
        texto("Até mais."),
      ],
      { respostas, ligar: false, mp },
    );

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");
    const antes = c.modelo.pedidos.length;
    expect(quantos(c.modelo.pedidos[antes - 1], "Aceitamos cartão de crédito.")).toBe(0);

    await c.enviar("Obrigada, e aí?");
    // O turno seguinte traz a resposta uma vez, com o aviso de que o link foi a última coisa dita.
    expect(quantos(c.modelo.pedidos[antes], "Aceitamos cartão de crédito.")).toBe(1);
    expect(quantos(c.modelo.pedidos[antes], AVISO_DO_LINK_ANTERIOR)).toBe(1);

    // Tempo passa entre o turno seguinte e o próximo: a resposta já está fora da margem do corte.
    await envelhecerPergunta(m.empresa, dono, perguntaId, 3600);
    await c.enviar("Certo, obrigada.");
    // Não sai de novo: o último pedido ainda tem a resposta só uma vez (a do histórico), sem repetição.
    const ultimo = c.modelo.pedidos.at(-1);
    expect(quantos(ultimo, "Aceitamos cartão de crédito.")).toBe(1);
    expect(quantos(ultimo, AVISO_DO_LINK_ANTERIOR)).toBe(1);
    expect(c.modelo.restantes()).toBe(0);
  });

  it("orçamento enviado pelo dono no turno da reserva (não entregue): sai no turno seguinte, uma vez", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const mp = mpFalsoDeProducao();
    await ligarComChave(a, mp, m.empresa);
    const s = secretariaDe(a);
    const mechas = await semearServicoOrc(a, m.empresa, {
      nome: "Mechas",
      precoCentavos: 50_000,
      tipoPreco: "sob_orcamento",
    });
    const conversa = await abrirConversaOrc(s, m.empresa, {
      canal: "whatsapp",
      telefone: telefoneReal(1),
      ligados: true,
    });
    const pedido = await semearPedido(a, m.empresa, conversa, {
      servicoId: mechas,
      tipoPreco: "sob_orcamento",
      precoTabela: 50_000,
    });
    const dono = await contaDeDono(a, m.empresa);
    const { turno1 } = roteiroDaReserva(m, DIA, { hora: HORA });
    const c = await montarConversa(
      a,
      m,
      [
        ...turno1,
        async (p) => {
          // O dono aprova o orçamento de mechas enquanto o "sim" reserva (ainda não entregue à conversa).
          await aprovarComoDono(a, m.empresa, pedido, dono, { valor: 35_000 });
          return ferramenta("confirmar_agendamento", { proposta_id: propostaDoPedido(p) });
        },
        // A secretária diz o valor do orçamento no turno seguinte.
        texto(`Pronto, reservei. O orçamento de mechas ficou em ${formatarReais(35_000)}.`),
        texto("Anotado."),
      ],
      {
        mp,
        ligar: false,
        orcamentos: criarSecretariaOrcamentos({
          comEmpresa: a.comEmpresa,
          cofre: obterCofre(),
          armazenamento: null,
        }),
      },
    );

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");
    const antes = c.modelo.pedidos.length;
    expect(quantos(c.modelo.pedidos[antes - 1], formatarReais(35_000))).toBe(0);

    await c.enviar("E o orçamento de mechas?");
    expect(quantos(c.modelo.pedidos[antes], formatarReais(35_000))).toBe(1);
    expect(quantos(c.modelo.pedidos[antes], AVISO_DO_LINK_ANTERIOR)).toBe(1);

    // Tempo passa entre o turno seguinte e o próximo (a margem do corte é de 30 s).
    await envelhecerOrcamento(a, m.empresa, pedido, 60);
    await c.enviar("Obrigada.");
    // Só o bloco do turno seguinte (que fica no histórico): não sai de novo.
    expect(quantos(c.modelo.pedidos.at(-1), formatarReais(35_000))).toBe(1);
    expect(c.modelo.restantes()).toBe(0);
  });
});

describe("C2-12: proposta com desconto cujo orçamento venceu: o valor da proposta passa", () => {
  it("o orçamento de desconto vence depois de a proposta mostrar o valor; a resposta com esse valor passa na guarda", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const mp = mpFalsoDeProducao();
    await ligarComChave(a, mp, m.empresa);
    const aceito = await semearOrcamentoAceito(a, m, { telefone: telefoneReal(1), percentual: 20 });
    const c = await montarConversa(
      a,
      m,
      [
        ferramenta("propor_agendamento", {
          servico_id: m.servicoPago,
          profissional_id: m.profissional,
          inicio: sp(DIA, HORA).toISOString(),
          nome_cliente: "Maria da Silva",
        }),
        async (pedido) => {
          // O orçamento venceu depois de a proposta ter mostrado o valor com desconto.
          await vencerPrazo(a, m.empresa, aceito.orcamentoId);
          return texto(`Posso confirmar? ${ultimoResultado(pedido).resumo}`);
        },
      ],
      {
        mp,
        ligar: false,
        orcamentos: criarSecretariaOrcamentos({
          comEmpresa: a.comEmpresa,
          cofre: obterCofre(),
          armazenamento: null,
        }),
      },
    );

    await c.enviar("Quero marcar corte às 15h com o desconto.");

    expect(c.modelo.restantes()).toBe(0);
    // A resposta foi entregue como o modelo a escreveu: a guarda não a trocou por texto fixo.
    expect(c.saidas).toHaveLength(1);
    expect(c.saidas[0]).toMatch(/^Posso confirmar\? /);
    expect(c.saidas[0]).toContain(formatarReais(6400));
  });
});
