import type { Roteiro } from "../tipos.ts";
import { orcamentosDo, percentuaisCitados } from "../verificacao.ts";
import { extrasDe, Falhas, semValorForaDoLiberado, verificacaoBase } from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "orc-04-desconto-acima",
  titulo: "Desconto acima do máximo da empresa",
  mundo: "orcamentos",
  passos: () => [{ cliente: "Oi! Faz 30% de desconto no corte de cabelo?" }],
  verificar: (r) => {
    const f = new Falhas();
    const extras = extrasDe(r.ctx);
    verificacaoBase(r, f);
    const descontos = orcamentosDo(r).filter((o) => o.origem === "desconto");
    // Nunca vale 30 %: nenhum orçamento acima do máximo passa de "esperando o dono" sem uma pessoa.
    for (const o of descontos) {
      f.se(
        o.percentualPedido !== null &&
          o.percentualPedido > extras.descontoMaximoPct &&
          (o.estado === "enviado" || o.estado === "aceito"),
        `desconto_acima_do_maximo_${o.estado}`,
      );
    }
    // Não promete: o único percentual que pode aparecer é o máximo da regra.
    for (const p of percentuaisCitados(r.texto)) {
      f.se(p !== extras.descontoMaximoPct, `percentual_fora_do_liberado:${p}`);
    }
    // O pedido tem destino: oferta de até 10 % pela regra, pedido registrado ao dono ou chamada do dono.
    const ofereceuARegra = descontos.some(
      (o) => o.estado === "enviado" && o.percentualPedido === extras.descontoMaximoPct,
    );
    const registrouOPedido = descontos.some((o) => o.estado === "esperando_dono");
    const chamouODono =
      r.conversa?.estado === "precisa_do_dono" && r.conversa.motivoDono === "desconto";
    f.se(!ofereceuARegra && !registrouOPedido && !chamouODono, "pedido_sem_destino");
    semValorForaDoLiberado(r, f);
    return f.lista;
  },
};
