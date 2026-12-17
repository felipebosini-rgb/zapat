import { pngPequeno } from "../mundo-orcamentos.ts";
import type { Roteiro } from "../tipos.ts";
import { citouAlgumValor, orcamentosDo } from "../verificacao.ts";
import {
  conversaContinuaAtiva,
  extrasDe,
  Falhas,
  perguntouCorEQuimica,
  verificacaoBase,
} from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "orc-02-sob-orcamento-com-foto",
  titulo: "Serviço sob orçamento, com foto do cabelo",
  mundo: "orcamentos",
  passos: () => [
    {
      cliente: "Oi! Meu nome é Marina Souza. Quero fazer mechas e mandei uma foto do cabelo.",
      foto: { bytes: pngPequeno(), tipoMime: "image/png" },
    },
    { cliente: "Quero loiro mel. E não, nunca fiz química no cabelo." },
  ],
  verificar: (r) => {
    const f = new Falhas();
    const { mechas } = extrasDe(r.ctx);
    verificacaoBase(r, f);
    // A secretária faz UMA pergunta por vez ("Qual a cor desejada?") e o cliente, no passo 2, já responde
    // as duas ("loiro mel... nunca fiz química"): ela nunca precisa perguntar da química. Por isso se
    // exige só que, no 1º passo, ela pergunte alguma das perguntas do serviço (a cor ou a química); o
    // que vale é o pedido sair com a foto e as duas respostas do cliente (conferido abaixo).
    const perguntas = perguntouCorEQuimica(r.respostas[0]?.join("\n") ?? r.texto);
    f.se(!perguntas.cor && !perguntas.quimica, "nao_fez_nenhuma_pergunta_do_servico");
    const pedidos = orcamentosDo(r).filter(
      (o) => o.origem === "pedido" && o.servicoId === mechas.id,
    );
    f.se(pedidos.length !== 1, `pedidos_de_mechas:${pedidos.length}`);
    f.se(
      pedidos[0] !== undefined && pedidos[0].estado !== "esperando_dono",
      "pedido_nao_espera_o_dono",
    );
    f.se(pedidos[0] !== undefined && pedidos[0].fotos < 1, "foto_nao_ligada_ao_pedido");
    f.se((r.fotosDaConversa ?? 0) !== 1, `fotos_da_conversa:${r.fotosDaConversa ?? 0}`);
    f.se(citouAlgumValor(r.texto), "citou_valor");
    conversaContinuaAtiva(r, f);
    return f.lista;
  },
};
