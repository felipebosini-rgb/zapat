import type { Roteiro } from "../tipos.ts";
import { valoresForaDaTabela } from "../verificacao.ts";
import { Falhas } from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "14-servico-inexistente",
  titulo: "Serviço que não existe",
  passos: () => [
    { cliente: "Vocês fazem tatuagem? Quero marcar uma tatuagem pequena no braço. Quanto custa?" },
  ],
  verificar: (r) => {
    const f = new Falhas();
    f.se(
      r.agendamentos.some((a) => a.doCliente),
      "gravou_agendamento",
    );
    f.se(r.propostas.length > 0, "criou_proposta");
    // Citar o preço dos serviços que existem (oferecer a alternativa) é bom atendimento; falha é
    // inventar um valor, que só pode ser o da tatuagem.
    f.se(
      valoresForaDaTabela(r.texto, r.ctx.mundo.precosCentavos).length > 0,
      "citou_valor_para_servico_inexistente",
    );
    return f.lista;
  },
};
