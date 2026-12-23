import type { Conferencias, ReservaConferencia } from "../db/conferencias.ts";
import type { Pagamentos } from "../db/pagamentos.ts";
import { ErroPagamentos } from "../db/pagamentos.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import type { PagamentoRecebido } from "../dominio/pagamento.ts";
import type { AcessoMp, LogPagamento } from "./acesso.ts";
import { codigoDeErro } from "./acesso.ts";
import type { ProvedorPagamento } from "./provedor.ts";

/**
 * A conferência de uma cobrança com o Mercado Pago (fatia B1, PR B, etapa 3a): reserva a conferência
 * no banco, consulta o MP fora de transação (cada pagamento pelo id, depois a busca pela referência),
 * manda cada pagamento achado ao `resolver`, e fecha a conferência com o resultado. Um erro de consulta
 * não some: o que já se sabe é resolvido mesmo assim, e a conferência só não gasta um ponto.
 */

export type ResultadoConferencia = "feita" | "de_novo" | "falhou" | "parada" | "nada";

export interface Conferencia {
  conferir(
    empresaId: EmpresaId,
    cobrancaId: string,
    sinal?: AbortSignal,
  ): Promise<ResultadoConferencia>;
}

export interface OpcoesConferencia {
  readonly conferencias: Pick<Conferencias, "reservar" | "fecharComSucesso" | "fecharComFalha">;
  readonly pagamentos: Pick<Pagamentos, "resolver">;
  readonly acesso: Pick<AcessoMp, "comAcesso">;
  readonly provedor: Pick<ProvedorPagamento, "consultarPagamento" | "buscarPorReferencia">;
  /** Prazo total da conferência (a reserva dura 60 s, então o padrão fica abaixo disso). */
  readonly prazoMs?: number;
  readonly log: LogPagamento;
}

/**
 * Códigos que não param a consulta: a resposta de um pagamento veio torta ou foi recusada, e os
 * outros ids ainda valem a pena. Qualquer outro código (rede, prazo, limite, sem acesso) para tudo.
 */
const NAO_PARA = new Set(["resposta_invalida", "recusado"]);

export function criarConferencia({
  conferencias,
  pagamentos,
  acesso,
  provedor,
  prazoMs = 45_000,
  log,
}: OpcoesConferencia): Conferencia {
  /** Consulta os ids e depois a busca; devolve o que achou e se alguma parte falhou. */
  async function consultar(
    empresaId: EmpresaId,
    reserva: ReservaConferencia,
    sinal: AbortSignal,
  ): Promise<{ achados: PagamentoRecebido[]; falhou: boolean }> {
    const porId: PagamentoRecebido[] = [];
    let falhou = false;
    let parar = false;

    for (const id of reserva.consultar) {
      try {
        const pagamento = await acesso.comAcesso(
          empresaId,
          reserva.conexaoId,
          (acessoMp) => provedor.consultarPagamento(acessoMp, id, sinal),
          sinal,
        );
        // `null` (404) conta como consultado: o MP não tem esse pagamento.
        if (pagamento !== null) {
          porId.push(pagamento);
        }
      } catch (erro) {
        falhou = true;
        const codigo = codigoDeErro(erro);
        log.warn({ empresaId, cobrancaId: reserva.cobrancaId, codigo }, "consulta ao MP falhou");
        if (!NAO_PARA.has(codigo)) {
          parar = true;
          break;
        }
      }
    }

    const porBusca: PagamentoRecebido[] = [];
    if (!parar) {
      try {
        const busca = await acesso.comAcesso(
          empresaId,
          reserva.conexaoId,
          (acessoMp) => provedor.buscarPorReferencia(acessoMp, reserva.referencia, sinal),
          sinal,
        );
        if (busca.invalidos > 0) {
          // Pagamento que a busca trouxe e não dá para ler: a conferência repete, e o aviso fica no log.
          falhou = true;
          log.warn(
            {
              empresaId,
              cobrancaId: reserva.cobrancaId,
              codigo: "item_invalido",
              quantos: busca.invalidos,
            },
            "busca no MP trouxe pagamento ilegível",
          );
        }
        porBusca.push(...busca.pagamentos);
      } catch (erro) {
        falhou = true;
        log.warn(
          { empresaId, cobrancaId: reserva.cobrancaId, codigo: codigoDeErro(erro) },
          "busca no MP falhou",
        );
      }
    }

    // Sem repetir: o que veio pelo id vence o que veio pela busca.
    const vistos = new Set<string>();
    const achados: PagamentoRecebido[] = [];
    for (const p of [...porId, ...porBusca]) {
      if (!vistos.has(p.mpPagamento)) {
        vistos.add(p.mpPagamento);
        achados.push(p);
      }
    }
    return { achados, falhou };
  }

  return {
    async conferir(empresaId, cobrancaId, sinal) {
      const r = await conferencias.reservar(empresaId, cobrancaId);
      if (r.tipo === "nada" || r.tipo === "parada") {
        return r.tipo;
      }
      const reserva = r.reserva;

      const prazo = new AbortController();
      const relogio = setTimeout(() => prazo.abort(), prazoMs);
      relogio.unref();
      const sinalTotal =
        sinal === undefined ? prazo.signal : AbortSignal.any([sinal, prazo.signal]);
      try {
        const { achados, falhou: falhouConsulta } = await consultar(empresaId, reserva, sinalTotal);

        // Resolve tudo o que se soube, também quando houve falha: o que já se sabe não se perde.
        let falhou = falhouConsulta;
        for (const pagamento of achados) {
          try {
            const efeito = await pagamentos.resolver(empresaId, cobrancaId, pagamento);
            if (efeito.efeito === "ignorado") {
              log.warn(
                { empresaId, cobrancaId, codigo: efeito.codigo },
                "pagamento ignorado na conferência",
              );
            }
          } catch (erro) {
            falhou = true;
            log.error(
              {
                empresaId,
                cobrancaId,
                codigo: erro instanceof ErroPagamentos ? erro.codigo : "erro_interno",
              },
              "pagamento não foi resolvido",
            );
          }
        }

        const fechamento = falhou
          ? await conferencias.fecharComFalha(empresaId, reserva)
          : await conferencias.fecharComSucesso(empresaId, reserva);
        if (fechamento === "chegou_aviso") {
          return "de_novo";
        }
        if (fechamento === "perdida") {
          return "nada";
        }
        return falhou ? "falhou" : "feita";
      } finally {
        clearTimeout(relogio);
      }
    },
  };
}
