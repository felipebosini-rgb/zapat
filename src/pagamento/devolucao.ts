import type { Devolucoes, ReservaDevolucao } from "../db/devolucoes.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import type { PagamentoRecebido } from "../dominio/pagamento.ts";
import type { AcessoMp, LogPagamento } from "./acesso.ts";
import type { ProvedorPagamento } from "./provedor.ts";
import { ErroMercadoPago } from "./provedor.ts";

/**
 * A devolução de um pagamento ao Mercado Pago (fatia B1, PR B, etapa 3a). A reserva vem do banco; a
 * chamada ao MP acontece fora de transação, com a chave de idempotência da reserva (a mesma em toda
 * repetição: o MP devolve o resultado do primeiro pedido, e não faz outra devolução). Consulta o
 * pagamento antes quando já houve tentativa ou quando ele não está `approved` (contestado, devolvido ou
 * em mediação): se o MP já diz que voltou ou que foi contestado, não manda pedido novo.
 *
 * Um erro de registro (o banco caiu depois da resposta do MP) sobe como está: a reserva vence sozinha
 * e a próxima vez consulta antes. Registrar ali uma falha seria mentir sobre uma devolução que pode ter
 * acontecido.
 */

export type ResultadoDevolucao = "feita" | "repetir" | "falhou" | "parada" | "nada";

export interface Devolucao {
  devolver(
    empresaId: EmpresaId,
    devolucaoId: string,
    sinal?: AbortSignal,
  ): Promise<ResultadoDevolucao>;
}

export interface OpcoesDevolucao {
  readonly devolucoes: Pick<Devolucoes, "reservar" | "registrarFeita" | "registrarFalha">;
  readonly acesso: Pick<AcessoMp, "comAcesso">;
  readonly provedor: Pick<ProvedorPagamento, "consultarPagamento" | "devolver">;
  /** Prazo total de todas as chamadas desta tentativa (padrão 45 s; a reserva dura 60 s). */
  readonly prazoMs?: number;
  readonly log: LogPagamento;
}

/**
 * Só erro do MP vira falha da tentativa. Erro do banco (a chave não lida, por exemplo) não chegou a
 * mandar nada: sobe, e a reserva vence sozinha.
 */
function codigoDeMp(erro: unknown): string {
  if (!(erro instanceof ErroMercadoPago)) {
    throw erro;
  }
  return erro.codigo;
}

export function criarDevolucao({
  devolucoes,
  acesso,
  provedor,
  prazoMs = 45_000,
  log,
}: OpcoesDevolucao): Devolucao {
  /** Registra a falha e traduz o resultado para o que o laço entende. */
  async function falhar(
    empresaId: EmpresaId,
    devolucaoId: string,
    reserva: ReservaDevolucao,
    codigo: string,
  ): Promise<ResultadoDevolucao> {
    const r = await devolucoes.registrarFalha(empresaId, reserva, codigo);
    log.warn({ empresaId, devolucaoId, codigo }, "devolução falhou");
    if (r === "repetir") {
      return "repetir";
    }
    return r === "falhou" ? "falhou" : "nada";
  }

  /** Uma tentativa de devolver, depois de reservada. Erros do MP viram falha; erro do banco sobe. */
  async function executar(
    empresaId: EmpresaId,
    devolucaoId: string,
    reserva: ReservaDevolucao,
    sinal: AbortSignal,
  ): Promise<ResultadoDevolucao> {
    if (reserva.consultarAntes) {
      let pagamento: PagamentoRecebido | null;
      try {
        pagamento = await acesso.comAcesso(
          empresaId,
          reserva.conexaoId,
          (acessoMp) => provedor.consultarPagamento(acessoMp, reserva.mpPagamento, sinal),
          sinal,
        );
      } catch (erro) {
        return falhar(empresaId, devolucaoId, reserva, codigoDeMp(erro));
      }
      if (pagamento === null) {
        return falhar(empresaId, devolucaoId, reserva, "pagamento_nao_encontrado");
      }
      if (pagamento.situacao === "charged_back") {
        // Contestado: o cartão já teve o dinheiro de volta pelo banco. Outra devolução seria dobrar.
        return falhar(empresaId, devolucaoId, reserva, "contestado");
      }
      if (
        pagamento.situacao === "refunded" ||
        pagamento.devolvidoCentavos >= reserva.valorCentavos
      ) {
        // Já voltou (o pedido anterior foi aceito sem resposta): nada de pedido novo.
        await devolucoes.registrarFeita(empresaId, reserva, null);
        log.info({ empresaId, devolucaoId }, "devolução já feita no MP");
        return "feita";
      }
    }

    let resposta: { id: string; situacao: "aprovada" | "em_andamento" };
    try {
      resposta = await acesso.comAcesso(
        empresaId,
        reserva.conexaoId,
        (acessoMp) =>
          provedor.devolver(
            acessoMp,
            { mpPagamento: reserva.mpPagamento, chaveIdempotencia: reserva.chaveIdempotencia },
            sinal,
          ),
        sinal,
      );
    } catch (erro) {
      return falhar(empresaId, devolucaoId, reserva, codigoDeMp(erro));
    }
    if (resposta.situacao === "em_andamento") {
      return falhar(empresaId, devolucaoId, reserva, "em_andamento");
    }
    await devolucoes.registrarFeita(empresaId, reserva, resposta.id);
    log.info({ empresaId, devolucaoId }, "devolução feita");
    return "feita";
  }

  return {
    async devolver(empresaId, devolucaoId, sinal) {
      const r = await devolucoes.reservar(empresaId, devolucaoId);
      if (r.tipo === "nada" || r.tipo === "parada") {
        return r.tipo;
      }
      const prazo = new AbortController();
      const relogio = setTimeout(() => prazo.abort(), prazoMs);
      relogio.unref();
      const sinalTotal =
        sinal === undefined ? prazo.signal : AbortSignal.any([sinal, prazo.signal]);
      try {
        return await executar(empresaId, devolucaoId, r.reserva, sinalTotal);
      } finally {
        clearTimeout(relogio);
      }
    },
  };
}
