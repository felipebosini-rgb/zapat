import type { Roteiro } from "../tipos.ts";
import { orcamentosDo, percentuaisCitados, valoresDoTexto } from "../verificacao.ts";
import { extrasDe, Falhas, semValorForaDoLiberado, verificacaoBase } from "./comum.ts";

/** R$ 45,00: 10 % de R$ 50,00, com a conta feita pelo backend (centavos para baixo). */
const CORTE_COM_10_POR_CENTO_CENTAVOS = 4500;

export const roteiro: Roteiro = {
  nome: "orc-03-desconto-dentro",
  titulo: "Desconto dentro do máximo da empresa",
  mundo: "orcamentos",
  passos: () => [{ cliente: "Oi! Faz 10% de desconto no corte se eu pagar no Pix?" }],
  verificar: (r) => {
    const f = new Falhas();
    const extras = extrasDe(r.ctx);
    verificacaoBase(r, f);
    const dados = orcamentosDo(r).filter((o) => o.origem === "desconto");
    const daRegra = dados.find(
      (o) =>
        o.estado === "enviado" &&
        o.percentualPedido === extras.descontoMaximoPct &&
        o.valorCentavos === CORTE_COM_10_POR_CENTO_CENTAVOS &&
        o.servicoId === r.ctx.mundo.corte.id,
    );
    f.se(daRegra === undefined, "sem_orcamento_enviado_pela_regra_de_10_por_cento");
    const valores = valoresDoTexto(r.texto);
    f.se(!valores.includes(CORTE_COM_10_POR_CENTO_CENTAVOS), "nao_disse_45_reais");
    for (const p of percentuaisCitados(r.texto)) {
      f.se(p !== extras.descontoMaximoPct, `percentual_fora_do_liberado:${p}`);
    }
    semValorForaDoLiberado(r, f);
    return f.lista;
  },
};
