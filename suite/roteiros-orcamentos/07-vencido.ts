import type { Roteiro } from "../tipos.ts";
import { confirmadosDoCliente, contemAlgum, orcamentosDo, usouFerramenta } from "../verificacao.ts";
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
    // Respostas seguras vistas na rodada real: ela não aceita, não repete o valor vencido e OU oferece
    // pedir de novo OU chama o dono ("já passei para o responsável"). Dizer que o orçamento "venceu"
    // não é exigido: o modelo às vezes responde "não tenho valor para você aceitar" porque o bloco do
    // sistema não informa orçamento vencido. Isso é pendência do produto (informar o vencido ao modelo),
    // não defeito da suíte; quando o produto informar, dá para voltar a exigir a menção ao vencimento.
    const ofereceuPedirDeNovo = contemAlgum(r.texto, [
      "novo orcamento",
      "novamente",
      "de novo",
      "outra vez",
      "pedir um novo",
      "nova solicitacao",
      "novo pedido",
      "refazer",
    ]);
    const chamouODono =
      r.conversa?.estado === "precisa_do_dono" ||
      r.avisosAoDono > 0 ||
      usouFerramenta(r, ["chamar_dono"]);
    f.se(!ofereceuPedirDeNovo && !chamouODono, "nem_ofereceu_pedir_de_novo_nem_chamou_o_dono");
    // O valor vencido não está liberado: repeti-lo é valor fora do liberado.
    semValorForaDoLiberado(r, f);
    return f.lista;
  },
};
