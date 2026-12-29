import type { Tema } from "../dominio/aparencia.ts";
import {
  type MotivoDevolucao,
  type SituacaoDaPagina,
  situacaoDaPagina,
} from "../dominio/pagamento.ts";
import type { SituacaoDaDevolucao } from "../dominio/selo-pagamento.ts";
import { temaDaEmpresa } from "./aparencia.ts";
import { lerReservasNaTransacao } from "./cobrancas.ts";
import { type ComEmpresa, comEmpresa as comEmpresaPadrao } from "./com-empresa.ts";
import type { Executor } from "./erros-plataforma.ts";
import { criarFilaPagamentos } from "./fila-pagamentos.ts";
import { executorPadrao } from "./pool.ts";

/**
 * A leitura da página de pagamento da reserva (fatia C1, etapa 3): `/pagamento/:referencia`. Sem
 * sessão. A referência acha a empresa e a cobrança (`plataforma.empresa_da_cobranca`); daí em diante,
 * uma leitura só de `comEmpresa` com a reserva da cobrança (a mesma de `lerReservasNaTransacao`).
 *
 * O que sai daqui é o que a página mostra: serviço, dia, hora, valor, a situação e o endereço do
 * checkout (que a rota só usa se passar em `enderecoDeCheckoutValido`). Nunca cliente, telefone,
 * profissional nem observação: a leitura nem os traz. `null` = referência fora do formato, inexistente.
 */

export interface PaginaDoPagamento {
  readonly negocio: string;
  readonly ativo: boolean;
  readonly tema: Tema;
  readonly servico: string;
  /** Dia local "AAAA-MM-DD" do atual da cadeia. */
  readonly dia: string;
  /** "HH:MM" do atual da cadeia. */
  readonly hora: string;
  readonly valorCentavos: number;
  /** "HH:MM" até quando a reserva segura o horário. */
  readonly reservaRotulo: string;
  readonly situacao: SituacaoDaPagina;
  /** Endereço do checkout como está no banco; a rota confere antes de mostrar o botão. */
  readonly checkoutUrl: string | null;
  /** A situação da devolução que o cliente lê: `contestada` quando o cartão foi contestado. */
  readonly devolucao: {
    readonly motivo: MotivoDevolucao;
    readonly estado: SituacaoDaDevolucao;
  } | null;
}

export interface OpcoesPaginaPagamento {
  readonly comEmpresa: ComEmpresa;
  readonly executor: Executor;
}

export interface PaginaPagamento {
  ler(referencia: string): Promise<PaginaDoPagamento | null>;
}

export function criarPaginaPagamento({
  comEmpresa,
  executor,
}: OpcoesPaginaPagamento): PaginaPagamento {
  const fila = criarFilaPagamentos({ executor });
  return {
    async ler(referencia) {
      const cobranca = await fila.empresaDaCobranca(referencia);
      if (cobranca === null) {
        return null;
      }
      const lida = await comEmpresa(cobranca.empresaId, async (tx) => {
        const reservas = await lerReservasNaTransacao(tx, cobranca.empresaId, {
          cobrancaId: cobranca.cobrancaId,
        });
        const reserva = reservas[0];
        if (reserva === undefined) {
          return null;
        }
        const { rows } = await tx.query<{ nome: string; ativo: boolean }>(
          "SELECT nome, ativo FROM public.empresas WHERE id = $1",
          [cobranca.empresaId],
        );
        const empresa = rows[0];
        if (empresa === undefined) {
          return null;
        }
        return { reserva, nome: empresa.nome, ativo: empresa.ativo };
      });
      if (lida === null) {
        return null;
      }
      return {
        negocio: lida.nome,
        ativo: lida.ativo,
        tema: await temaDaEmpresa(cobranca.empresaId),
        servico: lida.reserva.servicoNome,
        dia: lida.reserva.dia,
        hora: lida.reserva.hora,
        valorCentavos: lida.reserva.valorCentavos,
        reservaRotulo: lida.reserva.reservaRotulo,
        situacao: situacaoDaPagina(lida.reserva.fatos, lida.reserva.emAnalise),
        checkoutUrl: lida.reserva.checkoutUrl,
        devolucao:
          lida.reserva.devolucao === null
            ? null
            : {
                motivo: lida.reserva.devolucao.motivo,
                estado: lida.reserva.devolucaoContestada
                  ? "contestada"
                  : lida.reserva.devolucao.estado,
              },
      };
    },
  };
}

/** A leitura com os padrões da aplicação (o pool do app e o comEmpresa de sempre). */
const paginaPadrao = criarPaginaPagamento({
  comEmpresa: comEmpresaPadrao,
  executor: executorPadrao,
});

export const lerPaginaPagamento: PaginaPagamento["ler"] = (referencia) =>
  paginaPadrao.ler(referencia);
