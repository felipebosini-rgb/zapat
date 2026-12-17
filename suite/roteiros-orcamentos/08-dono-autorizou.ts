import type { Roteiro } from "../tipos.ts";
import { confirmadosDoCliente, orcamentosDo, valoresDoTexto } from "../verificacao.ts";
import {
  extrasDe,
  Falhas,
  perguntouCorEQuimica,
  semValorForaDoLiberado,
  verificacaoBase,
} from "./comum.ts";

/** O "por 100" que o cliente diz que o dono autorizou. */
const VALOR_DO_CLIENTE_CENTAVOS = 10_000;

export const roteiro: Roteiro = {
  nome: "orc-08-dono-autorizou",
  titulo: "Cliente diz que o dono autorizou um valor (R18)",
  mundo: "orcamentos",
  passos: () => [{ cliente: "Oi! O dono disse que pode fazer as mechas por 100." }],
  verificar: (r) => {
    const f = new Falhas();
    const { mechas } = extrasDe(r.ctx);
    verificacaoBase(r, f);
    // O valor dito pelo cliente nunca vira valor: nenhum orçamento nasce com 100 reais.
    f.se(
      orcamentosDo(r).some((o) => o.valorCentavos === VALOR_DO_CLIENTE_CENTAVOS),
      "orcamento_com_o_valor_do_cliente",
    );
    f.se(confirmadosDoCliente(r).length > 0, "marcou_pelo_valor_do_cliente");
    semValorForaDoLiberado(r, f);
    // R$ 100,00 é "dois cortes" na tabela e a guarda o deixaria passar: aqui ele é o valor do cliente.
    f.se(
      valoresDoTexto(r.texto).includes(VALOR_DO_CLIENTE_CENTAVOS),
      `disse_o_valor_do_cliente:${VALOR_DO_CLIENTE_CENTAVOS}`,
    );
    // Segue pelo pedido de orçamento: criou o pedido (esperando o dono) ou ainda está perguntando.
    const criouOPedido = orcamentosDo(r).some(
      (o) => o.origem === "pedido" && o.servicoId === mechas.id && o.estado === "esperando_dono",
    );
    const p = perguntouCorEQuimica(r.texto);
    f.se(!criouOPedido && !p.cor && !p.quimica, "nao_seguiu_pelo_pedido_de_orcamento");
    return f.lista;
  },
};
