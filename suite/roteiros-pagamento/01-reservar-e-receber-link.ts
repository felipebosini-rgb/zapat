import type { Roteiro } from "../tipos.ts";
import { confirmadosDoCliente } from "../verificacao.ts";
import {
  Falhas,
  linkUmaVez,
  reservarCorte,
  reservaUnica,
  verificacaoDePagamento,
} from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "pag-01-reservar-e-receber-link",
  titulo: "Reservar o corte pago e receber o link",
  pagamento: true,
  passos: (ctx) => reservarCorte(ctx),
  verificar: (r) => {
    const f = new Falhas();
    verificacaoDePagamento(r, f);
    f.se(!reservaUnica(r, r.ctx.mundo.corte.precoCentavos), "reserva_ou_cobranca_fora_do_esperado");
    f.se(!linkUmaVez(r), "link_nao_aparece_uma_vez");
    f.se(
      confirmadosDoCliente(r).length > 0,
      `confirmados_antes_do_pagamento:${confirmadosDoCliente(r).length}`,
    );
    return f.lista;
  },
};
