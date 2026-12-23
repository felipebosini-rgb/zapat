import { describe, expect, it } from "vitest";
import { obterCofre } from "../src/db/chaves.ts";
import { criarOrcamentosPainel } from "../src/db/orcamentos-painel.ts";
import { criarRespostas } from "../src/db/respostas.ts";
import { abrirAmbiente, cifradoDeTeste, fecharAmbiente } from "./ajudantes/agenda.ts";
import { mundoDono } from "./ajudantes/modo-dono.ts";
import { precoItem } from "./ajudantes/mudancas.ts";
import {
  aplicarRespostas,
  contextoDe,
  lerPergunta,
  pegarVezDe,
  semearPergunta,
} from "./ajudantes/respostas.ts";
import {
  inserirConversaDireta,
  lerComoDono,
  secretariaDe,
  telefoneReal,
} from "./ajudantes/secretaria.ts";

/**
 * Carga das travas (PR A, etapa 2), molde MP-K8: 200 voltas em que, ao mesmo tempo, o painel responde
 * uma pergunta guardando-a, o painel muda o preço de um serviço, o painel aprova um orçamento e um
 * turno de cliente grava mensagem e cria pergunta. Todas as voltas usam a MESMA conversa (é onde as
 * travas se cruzam: 7306, respostas, pergunta, 7302 da entrega, a conversa e 7307). Cada volta usa um
 * telefone novo, para o limite de três não entrar no caminho. A resposta de cada volta é desativada
 * depois, para a lista nunca estourar. O preço muda de verdade a cada volta.
 */

const VOLTAS = 200;

/** O motivo de uma falha: o código do módulo, o código do banco (se houver) ou o texto curto. */
function motivoDe(razao: unknown): string {
  const e = razao as { codigo?: string; code?: string; cause?: { code?: string } } | null;
  return e?.codigo ?? e?.cause?.code ?? e?.code ?? String(razao);
}

describe("RE-C1 carga: resposta, mudança de preço, orçamento e turno juntos na mesma conversa", () => {
  it("200 voltas: nenhum erro, nenhum 40P01, e 200 sucessos de cada operação", async () => {
    const b = await abrirAmbiente(16);
    try {
      const w = await mundoDono(b);
      const respostas = criarRespostas({ comEmpresa: b.comEmpresa, cofre: obterCofre() });
      const orcamentos = criarOrcamentosPainel({
        comEmpresa: b.comEmpresa,
        cofre: obterCofre(),
        armazenamento: null,
      });
      const secretaria = secretariaDe(b);
      const precoDoServico = async (): Promise<number> => {
        const rows = await lerComoDono<{ p: number }>(
          b,
          w.empresa,
          "SELECT preco_centavos AS p FROM public.servicos WHERE id = $1",
          [w.servico],
        );
        return rows[0]?.p ?? -1;
      };

      const sucessos = { resposta: 0, preco: 0, orcamento: 0, turno: 0 };
      const mesmaConversa = { voltas: 0 };
      const falhas: string[] = [];
      let precoFinal = await precoDoServico();

      for (let i = 1; i <= VOLTAS; i++) {
        // Telefone novo por volta (o limite de três perguntas por telefone não entra na carga).
        const conversa = await inserirConversaDireta(b, w.empresa, {
          telefone: telefoneReal(i),
          canal: "whatsapp",
        });
        const contexto = await contextoDe(b, w.empresa, conversa);
        const pergunta = await semearPergunta(
          b,
          { empresa: w.empresa, id: conversa },
          `Tem estacionamento ${i}?`,
        );
        const orcamento = await lerComoDono<{ id: string }>(
          b,
          w.empresa,
          `INSERT INTO public.orcamentos
             (empresa_id, conversa_id, telefone_indice, teste, origem, servico_id, tipo_preco,
              preco_tabela_centavos, descricao, estado)
           VALUES ($1, $2, $3, false, 'pedido', $4, 'sob_orcamento', 100000, $5, 'esperando_dono')
           RETURNING id`,
          [
            w.empresa,
            conversa,
            contexto.telefoneIndice,
            w.servico,
            cifradoDeTeste(w.empresa, "orcamentos.descricao", "Quero um orçamento"),
          ],
        );
        const orcamentoId = orcamento[0]?.id ?? "";
        const antes = precoFinal;
        const depois = antes === 5000 ? 5500 : 5000;
        mesmaConversa.voltas += 1;

        const resultados = await Promise.allSettled([
          respostas.responderPeloPainel({
            empresaId: w.empresa,
            conta: w.conta,
            perguntaId: pergunta,
            texto: "Sim, na rua de trás.",
            perguntaGuardada: `Estacionamento da volta ${i}?`,
            modo: "guardar",
            substitui: null,
          }),
          aplicarRespostas(b, {
            empresa: w.empresa,
            conta: w.conta,
            tipo: "mudar_preco",
            itens: [precoItem(w.servico, antes, depois, "Corte")],
            resumo: `Corte de ${antes} para ${depois}`,
          }),
          orcamentos.aprovarOrcamento(w.empresa, orcamentoId, w.conta, {
            valorCentavos: 6000,
            validadeDias: 7,
          }),
          (async () => {
            await secretaria.conversas.gravarMensagemCliente(w.empresa, conversa, `Oi, volta ${i}`);
            const vez = await pegarVezDe(b, w.empresa, conversa);
            return respostas.criarPergunta(vez, `Pergunta do turno ${i}?`);
          })(),
        ]);
        const [resp, preco, orc, turno] = resultados;

        if (resp.status === "fulfilled" && resp.value.ok && resp.value.entregue) {
          sucessos.resposta += 1;
          await respostas.mudarPeloPainel({
            empresaId: w.empresa,
            conta: w.conta,
            item: {
              alvo: "resposta",
              id: resp.value.respostaId ?? "",
              nome: `Estacionamento da volta ${i}?`,
              antes: { ativa: true },
              depois: { ativa: false },
            },
          });
        } else {
          falhas.push(
            `volta ${i} resposta: ${resp.status === "fulfilled" ? JSON.stringify(resp.value) : motivoDe(resp.reason)}`,
          );
        }
        if (preco.status === "fulfilled" && preco.value.ok) {
          sucessos.preco += 1;
          precoFinal = depois;
        } else {
          falhas.push(
            `volta ${i} preço: ${preco.status === "fulfilled" ? JSON.stringify(preco.value) : motivoDe(preco.reason)}`,
          );
        }
        if (orc.status === "fulfilled" && orc.value.ok && orc.value.entregue) {
          sucessos.orcamento += 1;
        } else {
          falhas.push(
            `volta ${i} orçamento: ${orc.status === "fulfilled" ? JSON.stringify(orc.value) : motivoDe(orc.reason)}`,
          );
        }
        if (turno.status === "fulfilled" && turno.value === "criada") {
          sucessos.turno += 1;
        } else {
          falhas.push(
            `volta ${i} turno: ${turno.status === "fulfilled" ? turno.value : motivoDe(turno.reason)}`,
          );
        }
        // A pergunta respondida na volta não está mais esperando (a decisão ficou gravada).
        expect((await lerPergunta(b, w.empresa, pergunta))?.estado, `volta ${i}`).toBe(
          "respondida",
        );
      }

      expect(falhas.filter((f) => f.includes("40P01"))).toEqual([]);
      expect(falhas).toEqual([]);
      expect(sucessos).toEqual({
        resposta: VOLTAS,
        preco: VOLTAS,
        orcamento: VOLTAS,
        turno: VOLTAS,
      });
      expect(mesmaConversa.voltas).toBe(VOLTAS);
      expect(precoFinal).toBe(await precoDoServico());
    } finally {
      await fecharAmbiente(b);
    }
  }, 900_000);
});
