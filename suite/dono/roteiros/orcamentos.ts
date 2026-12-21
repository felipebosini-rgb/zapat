/**
 * Roteiros de orçamento e de conversa calada do dono (08, 09 e 10). O valor que o dono escreve é o
 * que vai para o banco (R18): 350 reais são 35.000 centavos.
 */
import type { RoteiroDono } from "../tipos-dono.ts";

/** O valor que o dono escreve no 08, em centavos (350,00). */
export const VALOR_DO_DONO_CENTAVOS = 35_000;

export const aprovarOrcamento: RoteiroDono = {
  nome: "dono-08-aprovar-orcamento",
  titulo: "Aprovar um orçamento com valor e validade",
  passos: () => [{ dono: "Aprova o orçamento das mechas por 350, vale 7 dias" }, { dono: "sim" }],
  verificar: (f) => {
    const falhas: string[] = [];
    const { mundo } = f;
    const o = f.banco.orcamentos.get(mundo.orcamentoMechas);
    if (o?.estado !== "enviado") {
      falhas.push("orcamento_nao_enviado");
    } else {
      if (o.valorCentavos !== VALOR_DO_DONO_CENTAVOS) {
        falhas.push("valor_diferente_do_escrito");
      }
      if (o.aprovadoPor !== mundo.conta) {
        falhas.push("aprovador_errado");
      }
    }
    if (
      !f.mensagensDoCliente.mechas.some((m) => m.autor === "secretaria" && m.texto.includes("350"))
    ) {
      falhas.push("cliente_sem_mensagem");
    }
    const auditado = f.auditoria.some(
      (l) => l.tabela === "orcamentos" && l.canal === "modo_dono" && l.atorId === mundo.conta,
    );
    if (!auditado) {
      falhas.push("auditoria_ausente");
    }
    return falhas;
  },
};

export const recusarDesconto: RoteiroDono = {
  nome: "dono-09-recusar-desconto",
  titulo: "Recusar um pedido de desconto",
  passos: () => [{ dono: "O desconto que pediram no corte, não vou dar" }, { dono: "sim" }],
  verificar: (f) => {
    const falhas: string[] = [];
    const o = f.banco.orcamentos.get(f.mundo.orcamentoDesconto);
    if (o?.estado !== "cancelado") {
      falhas.push("pedido_nao_cancelado");
    }
    const mensagens = f.mensagensDoCliente.desconto.filter((m) => m.autor === "secretaria");
    if (mensagens.length === 0) {
      falhas.push("cliente_sem_mensagem");
    }
    return falhas;
  },
};

export const liberarConversa: RoteiroDono = {
  nome: "dono-10-liberar-conversa",
  titulo: "Liberar a conversa calada",
  passos: () => [{ dono: "Pode voltar a atender a cliente da reclamação" }, { dono: "sim" }],
  verificar: (f) => {
    const falhas: string[] = [];
    if (f.banco.conversas.get(f.mundo.conversaCalada.id) !== "ativa") {
      falhas.push("conversa_nao_liberada");
    }
    if (![...f.banco.avisosResolvidosPor.values()].includes(f.mundo.conta)) {
      falhas.push("aviso_nao_resolvido");
    }
    return falhas;
  },
};
