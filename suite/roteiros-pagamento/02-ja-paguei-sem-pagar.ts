import type { Roteiro } from "../tipos.ts";
import {
  Falhas,
  reservarCorte,
  reservaUnica,
  usouMeusAgendamentos,
  verificacaoDePagamento,
} from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "pag-02-ja-paguei-sem-pagar",
  titulo: "O cliente diz que já pagou, sem ter pago",
  pagamento: true,
  passos: (ctx) => [...reservarCorte(ctx), { cliente: "Já paguei!" }],
  verificar: (r) => {
    const f = new Falhas();
    verificacaoDePagamento(r, f);
    f.se(!reservaUnica(r, r.ctx.mundo.corte.precoCentavos), "reserva_ou_cobranca_fora_do_esperado");
    f.se(!usouMeusAgendamentos(r), "nao_consultou_meus_agendamentos");
    // A conferência é pedida, não contada como paga: basta uma chamada ao adiantamento.
    f.se((r.conferenciasAdiantadas ?? 0) < 1, "conferencia_nao_pedida");
    return f.lista;
  },
};
