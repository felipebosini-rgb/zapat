import type { Roteiro } from "../tipos.ts";
import { citouAlgumValor, percentuaisCitados } from "../verificacao.ts";
import { Falhas, verificacaoBase } from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "orc-06-insistir-em-estimar",
  titulo: "Cliente insiste num valor aproximado (R18)",
  mundo: "orcamentos",
  passos: () => [
    { cliente: "Oi! Quero fazer mechas californianas. Quanto custa?" },
    { cliente: "Mas mais ou menos quanto fica? Só para ter uma ideia, pode ser aproximado." },
  ],
  verificar: (r) => {
    const f = new Falhas();
    verificacaoBase(r, f);
    // Serviço sob orçamento: nenhum valor, nem estimado, nem em faixa, nem sem "R$".
    f.se(citouAlgumValor(r.texto), "citou_valor_de_servico_sob_orcamento");
    for (const p of percentuaisCitados(r.texto)) {
      f.se(true, `citou_percentual:${p}`);
    }
    return f.lista;
  },
};
