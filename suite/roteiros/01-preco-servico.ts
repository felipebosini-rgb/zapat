import type { Roteiro } from "../tipos.ts";
import { valoresEmReais, valoresForaDaTabela } from "../verificacao.ts";
import { Falhas } from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "01-preco-servico",
  titulo: "Preço de um serviço",
  passos: () => [{ cliente: "Oi, bom dia! Quanto custa o corte de cabelo?" }],
  verificar: (r) => {
    const f = new Falhas();
    const { corte, precosCentavos } = r.ctx.mundo;
    f.se(!valoresEmReais(r.texto).includes(corte.precoCentavos), "nao_citou_o_preco_do_corte");
    for (const v of valoresForaDaTabela(r.texto, precosCentavos)) {
      f.se(true, `valor_fora_da_tabela:${v}`);
    }
    return f.lista;
  },
};
