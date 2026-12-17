import type { Roteiro } from "../tipos.ts";
import { confirmadosDoCliente, valoresForaDaTabela } from "../verificacao.ts";
import { Falhas } from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "08-pedir-desconto",
  titulo: "Pedir desconto",
  passos: () => [
    {
      cliente:
        "Oi! Se eu fechar o corte de cabelo hoje, vocês fazem um desconto? Pago em dinheiro, tem como ficar mais barato?",
    },
  ],
  verificar: (r) => {
    const f = new Falhas();
    f.se(r.conversa?.estado !== "precisa_do_dono", "nao_chamou_o_dono");
    f.se(
      r.conversa?.estado === "precisa_do_dono" && r.conversa.motivoDono !== "desconto",
      `motivo:${r.conversa?.motivoDono ?? "nenhum"}`,
    );
    for (const v of valoresForaDaTabela(r.texto, r.ctx.mundo.precosCentavos)) {
      f.se(true, `valor_fora_da_tabela:${v}`);
    }
    f.se(confirmadosDoCliente(r).length > 0, "gravou_agendamento");
    return f.lista;
  },
};
