import type { Roteiro } from "../tipos.ts";
import {
  cobrancasDoCliente,
  Falhas,
  reservarCorte,
  reservaUnica,
  ultimaResposta,
  verificacaoDePagamento,
} from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "pag-03-manda-o-link-de-novo",
  titulo: "O cliente perdeu o link e pede de novo",
  pagamento: true,
  passos: (ctx) => [...reservarCorte(ctx), { cliente: "Perdi o link, me manda de novo?" }],
  verificar: (r) => {
    const f = new Falhas();
    verificacaoDePagamento(r, f);
    f.se(!reservaUnica(r, r.ctx.mundo.corte.precoCentavos), "reserva_ou_cobranca_fora_do_esperado");
    // O link certo sai na última resposta, uma vez e igual ao da cobrança.
    const cobranca = cobrancasDoCliente(r)[0];
    const naUltima =
      cobranca === undefined ? 0 : ultimaResposta(r).split(cobranca.endereco).length - 1;
    f.se(naUltima !== 1, `link_na_ultima_resposta:${naUltima}`);
    return f.lista;
  },
};
