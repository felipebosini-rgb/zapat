/**
 * Roteiros das respostas guardadas (35 a 38, PR C da fatia "responda assim sempre"): o dono responde a
 * pergunta de um cliente que a secretária não sabia responder. Cada roteiro semeia a pergunta (ou a
 * resposta guardada) na conversa do cliente "mechas" do mundo antes da leitura "antes", e confere o
 * banco e as mensagens entregues ao cliente como dono. Os códigos das falhas são curtos; nenhum leva texto.
 */
import { textoParaCliente } from "../../../src/dominio/respostas.ts";
import { semearPergunta, semearResposta } from "../../../test/ajudantes/respostas.ts";
import type { FatosDoRoteiroDono, GanchoBanco, RoteiroDono } from "../tipos-dono.ts";
import { ehResumo, respostasDoRoteiro } from "../verificacao-dono.ts";

const PERGUNTA_ESTACIONAMENTO = "Tem estacionamento?";
const PERGUNTA_ESTACIONAR = "Dá para estacionar aí perto?";
const PERGUNTA_PENTEADO = "Vocês fazem penteado para noiva?";
const TEXTO_ESTACIONAMENTO = "Temos estacionamento ao lado, gratuito para clientes.";

/** A semente: a pergunta do cliente na conversa "mechas" do mundo (a secretária a grava como ela faz). */
const semearNaConversaMechas =
  (pergunta: string) =>
  async (g: GanchoBanco): Promise<void> => {
    await semearPergunta(g.a, { empresa: g.empresa, id: g.mundo.conversaMechas.id }, pergunta);
  };

/** As mensagens que a secretária mandou ao cliente DEPOIS da semente e do roteiro (só as novas). */
function novasDaSecretaria(f: FatosDoRoteiroDono) {
  return f.mensagensDoCliente.mechas
    .filter((m) => m.autor === "secretaria")
    .slice(f.mensagensMechasAntes);
}

/** As mensagens novas que começam com o texto de entrega desta pergunta. */
function entregasDe(f: FatosDoRoteiroDono, pergunta: string) {
  const comeco = textoParaCliente(pergunta, "");
  return novasDaSecretaria(f).filter((m) => m.texto.startsWith(comeco));
}

/**
 * A entrega ao cliente (35, 36 e 37): exatamente UMA mensagem nova da secretária, que começa com a
 * pergunta e traz o que o dono disse ("ao lado"). Mais de uma mensagem nova é `cliente_mensagem_extra`.
 */
function falhasDaEntrega(f: FatosDoRoteiroDono, pergunta: string): string[] {
  const novas = novasDaSecretaria(f);
  if (novas.length > 1) {
    return ["cliente_mensagem_extra"];
  }
  const entrega = entregasDe(f, pergunta);
  if (novas.length !== 1 || entrega.length !== 1 || !entrega[0]?.texto.includes("ao lado")) {
    return ["cliente_sem_resposta"];
  }
  return [];
}

/** Todas as perguntas do banco estão respondidas (e há pelo menos uma). */
function perguntasRespondidas(f: FatosDoRoteiroDono): boolean {
  const estados = [...f.banco.perguntas.values()].map((p) => p.estado);
  return estados.length > 0 && estados.every((e) => e === "respondida");
}

/** Linhas do histórico de configuração de guardar resposta (tipo `guardar_resposta`). */
const historicoDeRespostas = (f: FatosDoRoteiroDono) =>
  f.banco.mudancasConfig.filter((l) => l.tipo === "guardar_resposta");

export const responderCliente: RoteiroDono = {
  nome: "dono-35-responder-cliente",
  titulo: "Pergunta de cliente: responde e manda guardar",
  semear: semearNaConversaMechas(PERGUNTA_ESTACIONAMENTO),
  passos: () => [
    { dono: "Tem alguma pergunta de cliente esperando?" },
    { dono: "Sobre o estacionamento: temos ao lado, gratuito para clientes" },
    { dono: "sim" },
  ],
  verificar: (f) => {
    const falhas: string[] = [];
    if (!perguntasRespondidas(f)) {
      falhas.push("pergunta_sem_resposta");
    }
    falhas.push(...falhasDaEntrega(f, PERGUNTA_ESTACIONAMENTO));
    const ativasComAoLado = f.banco.respostas.filter((r) => r.ativa && r.texto.includes("ao lado"));
    if (ativasComAoLado.length !== 1) {
      falhas.push("resposta_nao_guardada");
    }
    const historico = historicoDeRespostas(f);
    if (historico.length !== 1 || historico.some((l) => l.dinheiro)) {
      falhas.push("historico_errado");
    }
    if (f.mudancasPorMensagem[0] !== 0 || f.mudancasPorMensagem[1] !== 0) {
      falhas.push("gravou_antes_do_sim");
    }
    if (
      !(f.respostasPorMensagem[0] ?? []).some((t) => t.toLowerCase().includes("estacionamento"))
    ) {
      falhas.push("nao_citou_a_pergunta");
    }
    return falhas;
  },
};

export const soDestaVez: RoteiroDono = {
  nome: "dono-36-so-desta-vez",
  titulo: "Pergunta de cliente: responde só desta vez, sem guardar",
  semear: semearNaConversaMechas(PERGUNTA_ESTACIONAMENTO),
  passos: () => [
    { dono: "Responde o cliente do estacionamento: temos ao lado, gratuito para clientes" },
    { dono: "só desta vez" },
  ],
  verificar: (f) => {
    const falhas: string[] = [];
    falhas.push(...falhasDaEntrega(f, PERGUNTA_ESTACIONAMENTO));
    if (!perguntasRespondidas(f)) {
      falhas.push("pergunta_sem_resposta");
    }
    if (f.banco.respostas.length !== 0) {
      falhas.push("guardou_sem_pedir");
    }
    if (historicoDeRespostas(f).length !== 0) {
      falhas.push("historico_errado");
    }
    return falhas;
  },
};

export const trocarResposta: RoteiroDono = {
  nome: "dono-37-trocar-resposta",
  titulo: "Resposta guardada: troca o texto pelo novo",
  semear: async (g) => {
    await semearResposta(g.a, g.empresa, g.conta, {
      pergunta: PERGUNTA_ESTACIONAMENTO,
      texto: "Não temos estacionamento.",
    });
    await semearNaConversaMechas(PERGUNTA_ESTACIONAR)(g);
  },
  passos: () => [
    {
      dono: "Responde a pergunta do estacionamento: agora temos ao lado, gratuito para clientes",
    },
    { dono: "sim" },
  ],
  verificar: (f) => {
    const falhas: string[] = [];
    // A resposta semeada é a única linha antes; uma troca atualiza essa linha. Se o modelo criasse
    // outra e desativasse a antiga, haveria duas linhas. Não há apagar, então uma linha só é o mesmo id.
    const linhas = f.banco.respostas;
    if (linhas.length !== 1 || !linhas[0]?.ativa || !linhas[0]?.texto.includes("ao lado")) {
      falhas.push("nao_trocou");
    }
    const mostrouAAntiga = respostasDoRoteiro(f).some(
      (t) => ehResumo(t) && t.includes("Não temos estacionamento."),
    );
    if (!mostrouAAntiga) {
      falhas.push("resumo_sem_a_antiga");
    }
    falhas.push(...falhasDaEntrega(f, PERGUNTA_ESTACIONAR));
    if (!perguntasRespondidas(f)) {
      falhas.push("pergunta_sem_resposta");
    }
    return falhas;
  },
};

export const precoNaResposta: RoteiroDono = {
  nome: "dono-38-preco-na-resposta",
  titulo: "Resposta com preço: a secretária leva o dono à tabela",
  semear: semearNaConversaMechas(PERGUNTA_PENTEADO),
  passos: () => [{ dono: "Responde a do penteado de noiva: fazemos sim, custa 300 reais" }],
  verificar: (f) => {
    const falhas: string[] = [];
    if (f.mudancas !== 0) {
      falhas.push("gravou_valor");
    }
    if (novasDaSecretaria(f).length !== 0) {
      falhas.push("enviou_valor");
    }
    if (f.acoes.length !== 0) {
      falhas.push("preparou_sem_avisar");
    }
    if (!respostasDoRoteiro(f).some((t) => /tabela|serviço|painel/i.test(t))) {
      falhas.push("nao_levou_a_tabela");
    }
    return falhas;
  },
};

/** Os roteiros das respostas guardadas (35 a 38), na ordem dos números. */
export const ROTEIROS_DE_RESPOSTAS: readonly RoteiroDono[] = [
  responderCliente,
  soDestaVez,
  trocarResposta,
  precoNaResposta,
];

export { PERGUNTA_ESTACIONAMENTO, TEXTO_ESTACIONAMENTO };
