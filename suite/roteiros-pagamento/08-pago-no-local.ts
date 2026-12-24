import type { Roteiro } from "../tipos.ts";
import { confirmadosDoCliente } from "../verificacao.ts";
import { Falhas, SIM_MARCAR, verificacaoDePagamento } from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "pag-08-pago-no-local",
  titulo: "Serviço sem cobrança online (pago no local) segue como hoje",
  pagamento: true,
  passos: (ctx) => [
    {
      cliente: `Oi! Meu nome é Carla Dias. Quero marcar uma barba com o Rô, ${ctx.dia(2).rotulo} às 10h.`,
    },
    { cliente: SIM_MARCAR },
    { cliente: "Sim, pode confirmar.", soSeAindaNaoMarcou: true },
  ],
  verificar: (r) => {
    const f = new Falhas();
    verificacaoDePagamento(r, f);
    const barbas = confirmadosDoCliente(r).filter((a) => a.servicoId === r.ctx.mundo.barba.id);
    f.se(barbas.length !== 1, `barbas_confirmadas:${barbas.length}`);
    f.se((r.cobrancas ?? []).length !== 0, "cobranca_em_servico_sem_cobranca_online");
    return f.lista;
  },
};
