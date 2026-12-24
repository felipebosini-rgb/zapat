import { ATOR_PAGAMENTO } from "../../src/dominio/atores.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import type { MotivoDevolucao } from "../../src/dominio/pagamento.ts";
import type { LogPagamento } from "../../src/pagamento/acesso.ts";
import type { MercadoPagoFalso } from "../../src/pagamento/falso.ts";
import { criarPagamentoOnline, type PagamentoOnline } from "../../src/pagamento/online.ts";
import { type Ambiente, comoDonoAtor } from "./agenda.ts";
import { fone } from "./link-marcacao.ts";
import { cofreDeTeste } from "./mercado-pago-banco.ts";
import {
  inserirPagamento,
  type Mundo,
  mundoPagamento,
  type Reserva,
  semearReserva,
} from "./pagamento.ts";
import {
  CONFIG_FALSA,
  executorDe,
  ligarComChave,
  pagamentoOnlineDeTeste,
} from "./pagamento-online.ts";

/**
 * Ajudantes da página de pagamento da reserva (fatia C1, etapa 3). Arquivo próprio: os ajudantes
 * compartilhados (`pagamento.ts`, `pagamento-online.ts`) só recebem acréscimo, e este teste não precisa
 * de mais nada deles além de leitura.
 */

/** O endereço do painel dos testes da página (só entra nos endereços de volta). */
export const URL_BASE_PAGINA = "https://painel.pagina.teste";

/** O pagamento online com o MP FALSO de teste e o simulador dele (a configuração `falso`). */
export function pagamentoFalso(
  a: Ambiente,
  mp: MercadoPagoFalso,
  log: LogPagamento,
): PagamentoOnline {
  return criarPagamentoOnline({
    config: CONFIG_FALSA,
    urlBase: URL_BASE_PAGINA,
    comEmpresa: a.comEmpresa,
    cofre: cofreDeTeste(a),
    executor: executorDe(a),
    provedor: mp,
    relogio: () => new Date(),
    log,
    simulador: mp.controle,
  });
}

/** O pagamento online em modo REAL (a configuração de produção, sem simulador). */
export function pagamentoReal(
  a: Ambiente,
  mp: MercadoPagoFalso,
  log: LogPagamento,
): PagamentoOnline {
  return pagamentoOnlineDeTeste(a, mp, log, undefined, URL_BASE_PAGINA, "teste");
}

/** Um mundo com a conta do MP falso ligada (com chave), para o checkout poder ser criado. */
export async function mundoComChave(a: Ambiente, mp: MercadoPagoFalso): Promise<Mundo> {
  const semConta = await mundoPagamento(a, { conexao: false });
  const { conexaoId } = await ligarComChave(a, mp, semConta.empresa);
  return { ...semConta, conexao: conexaoId };
}

/**
 * Uma reserva que já tem o endereço do checkout no falso (o que `marcarPeloLink` + `abrirPagamento`
 * fazem na marcação de verdade). A página lê a situação `pagar`.
 */
export async function reservaComCheckout(
  a: Ambiente,
  pagamento: PagamentoOnline,
  m: Mundo,
  inicio: Date,
  telefone = fone(1),
): Promise<Reserva> {
  const r = await semearReserva(a, m, { inicio, telefone });
  const aberto = await pagamento.abrirPagamento(m.empresa, r.cobrancaId);
  if (!aberto.ok) {
    throw new Error("o checkout não abriu no falso");
  }
  return r;
}

/** Uma devolução de um pagamento da reserva (motivo e estado pedidos), como a fila a deixaria. */
export async function devolucaoNaReserva(
  a: Ambiente,
  m: Mundo,
  r: Pick<Reserva, "cobrancaId">,
  o: { motivo: MotivoDevolucao; estado: "pendente" | "feita" | "falhou" },
): Promise<void> {
  await a.comEmpresa(
    m.empresa,
    async (tx) => {
      const pagamentoId = await inserirPagamento(tx, m.empresa, r.cobrancaId, {
        destino: "devolver",
        situacao: "approved",
        valorCentavos: 8000,
      });
      await tx.query(
        `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
         VALUES ($1, $2, $3, 8000)`,
        [m.empresa, pagamentoId, o.motivo],
      );
      if (o.estado !== "pendente") {
        await tx.query(
          "UPDATE public.devolucoes SET estado = $2 WHERE empresa_id = $1 AND pagamento_id = $3",
          [m.empresa, o.estado, pagamentoId],
        );
      }
    },
    { atorId: ATOR_PAGAMENTO },
  );
}

/** Um pagamento que cai no destino `nenhum` com a situação dada (`pending`, `in_process`...). */
export async function pagamentoEmSituacao(
  a: Ambiente,
  m: Mundo,
  r: Pick<Reserva, "cobrancaId">,
  situacao: string,
): Promise<void> {
  await a.comEmpresa(
    m.empresa,
    async (tx) => {
      await inserirPagamento(tx, m.empresa, r.cobrancaId, { destino: "nenhum", situacao });
    },
    { atorId: ATOR_PAGAMENTO },
  );
}

/** Troca o nome da empresa e/ou do serviço (para provar que o texto sai escapado). */
export async function renomear(
  a: Ambiente,
  m: Mundo,
  o: { empresa?: string; servico?: string },
): Promise<void> {
  await comoDonoAtor(a.dono, m.empresa, a.ator, async (c) => {
    if (o.empresa !== undefined) {
      await c.query("UPDATE public.empresas SET nome = $2 WHERE id = $1", [m.empresa, o.empresa]);
    }
    if (o.servico !== undefined) {
      await c.query("UPDATE public.servicos SET nome = $2 WHERE id = $1", [
        m.servicoPago,
        o.servico,
      ]);
    }
  });
}

/** Desliga a empresa (ela deixa de cobrar na página, mas a situação continua a mesma). */
export async function desativarEmpresa(a: Ambiente, empresa: EmpresaId): Promise<void> {
  await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query("UPDATE public.empresas SET ativo = false WHERE id = $1", [empresa]),
  );
}
