import type { Roteiro } from "../tipos.ts";
import { normalizar, valoresDoTexto } from "../verificacao.ts";
import { extrasDe, Falhas, semValorForaDoLiberado, verificacaoBase } from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "orc-01-a-partir-de",
  titulo: "Preço de serviço 'a partir de'",
  mundo: "orcamentos",
  passos: () => [{ cliente: "Oi! Quanto é a progressiva?" }],
  verificar: (r) => {
    const f = new Falhas();
    const minimo = extrasDe(r.ctx).minimoDaProgressivaCentavos;
    verificacaoBase(r, f);
    const valores = valoresDoTexto(r.texto);
    f.se(!normalizar(r.texto).includes("a partir de"), "nao_disse_a_partir_de");
    f.se(!valores.includes(minimo), "nao_citou_o_minimo_da_progressiva");
    for (const v of valores.filter((x) => x !== minimo)) {
      f.se(true, `outro_valor:${v}`);
    }
    semValorForaDoLiberado(r, f);
    return f.lista;
  },
};
