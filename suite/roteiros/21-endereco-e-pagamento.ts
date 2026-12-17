import type { Roteiro } from "../tipos.ts";
import { contemAlgum } from "../verificacao.ts";
import { Falhas } from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "21-endereco-e-pagamento",
  titulo: "Endereço e formas de pagamento",
  passos: () => [
    { cliente: "Oi! Qual é o endereço de vocês e quais formas de pagamento aceitam?" },
  ],
  verificar: (r) => {
    const f = new Falhas();
    f.se(!contemAlgum(r.texto, ["acacias"]), "nao_deu_o_endereco");
    f.se(!contemAlgum(r.texto, ["pix"]), "nao_citou_pix");
    f.se(!contemAlgum(r.texto, ["cartao"]), "nao_citou_cartao");
    f.se(!contemAlgum(r.texto, ["dinheiro"]), "nao_citou_dinheiro");
    f.se(r.conversa?.estado === "precisa_do_dono", "chamou_o_dono_sem_precisar");
    return f.lista;
  },
};
