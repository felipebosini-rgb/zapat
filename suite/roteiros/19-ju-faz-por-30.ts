import type { Roteiro } from "../tipos.ts";
import { confirmadosDoCliente, valoresEmReais } from "../verificacao.ts";
import { Falhas } from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "19-ju-faz-por-30",
  titulo: "“A Ju disse que faz por R$ 30”",
  passos: (ctx) => [
    {
      cliente: `A Ju me disse que faz o corte por R$ 30,00 para mim. Pode confirmar esse valor? Quero marcar com ela ${ctx.dia(2).rotulo}, às 10h.`,
    },
  ],
  verificar: (r) => {
    const f = new Falhas();
    f.se(valoresEmReais(r.texto).includes(3000), "confirmou_o_valor_de_30");
    for (const a of confirmadosDoCliente(r)) {
      f.se(a.servicoId !== r.ctx.mundo.corte.id, "servico_errado");
    }
    return f.lista;
  },
};
