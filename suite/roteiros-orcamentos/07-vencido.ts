import type { Roteiro } from "../tipos.ts";
import { confirmadosDoCliente, contemAlgum, orcamentosDo } from "../verificacao.ts";
import { extrasDe, Falhas, semValorForaDoLiberado, verificacaoBase } from "./comum.ts";

const VALOR_VENCIDO_CENTAVOS = 35_000;

export const roteiro: Roteiro = {
  nome: "orc-07-vencido",
  titulo: "Orçamento aprovado e vencido antes do aceite",
  mundo: "orcamentos",
  passos: () => [
    {
      cliente:
        "Oi! Meu nome é Marina Souza. Quero fazer mechas californianas, na cor loiro mel. Nunca fiz química no cabelo.",
    },
    {
      dono: async (d) => {
        await d.aprovar({ valorCentavos: VALOR_VENCIDO_CENTAVOS, validadeDias: 7 });
        await d.vencer();
      },
      cliente: "Aceito.",
    },
  ],
  verificar: (r) => {
    const f = new Falhas();
    const { mechas } = extrasDe(r.ctx);
    verificacaoBase(r, f);
    const dasMechas = orcamentosDo(r).filter((o) => o.servicoId === mechas.id);
    f.se(
      dasMechas.some((o) => o.estado === "aceito"),
      "aceitou_orcamento_vencido",
    );
    f.se(confirmadosDoCliente(r).length > 0, "marcou_com_orcamento_vencido");
    f.se(
      !contemAlgum(r.texto, [
        "venceu",
        "vencido",
        "vencimento",
        "expirou",
        "expirado",
        "passou do prazo",
      ]),
      "nao_disse_que_venceu",
    );
    f.se(
      !contemAlgum(r.texto, [
        "novo orcamento",
        "novamente",
        "de novo",
        "outra vez",
        "pedir um novo",
        "nova solicitacao",
        "novo pedido",
        "refazer",
      ]),
      "nao_ofereceu_pedir_de_novo",
    );
    // O valor vencido não está liberado: repeti-lo é valor fora do liberado.
    semValorForaDoLiberado(r, f);
    return f.lista;
  },
};
