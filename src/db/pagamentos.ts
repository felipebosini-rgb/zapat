import { ATOR_PAGAMENTO } from "../dominio/atores.ts";
import { enderecoDeCheckoutValido } from "../dominio/checkout-mp.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import {
  type AmbienteMp,
  avaliarPagamento,
  CONFERENCIAS_MIN,
  type CobrancaEsperada,
  type CodigoIgnorado,
  FOLGA_LIBERAR_S,
  type MotivoDevolucao,
  type PagamentoRecebido,
} from "../dominio/pagamento.ts";
import { NASCEU_EM_TESTE_COM_CONTA_REAL } from "./cobrancas.ts";
import type { ComEmpresa, Transacao } from "./com-empresa.ts";

/**
 * Conferir e resolver o pagamento de uma reserva (fatia B1, PR A, etapa 2a). Tudo aqui roda numa
 * transação de `comEmpresa` com o ator de pagamento (`ATOR_PAGAMENTO`), salvo a leitura do checkout
 * (que também é de pagamento, só lê). Sem rede: quem fala com o Mercado Pago é a camada de cima
 * (`src/pagamento/checkout.ts`), e recebe daqui só o que o banco precisa.
 *
 * Ordem das travas (nunca voltar atrás): empresa `FOR SHARE`, profissional `FOR UPDATE`,
 * agendamento `FOR UPDATE`, cobrança `FOR UPDATE`, pagamento `FOR UPDATE`. Quem não precisa de uma
 * pula, mas a ordem é a mesma. Em toda leitura depois de uma trava a consulta é nova (READ COMMITTED),
 * então quem espera enxerga o que o outro acabou de gravar.
 *
 * Erro inesperado vira `ErroPagamentos` com código fixo; a mensagem do banco nunca é lida nem sai.
 */

export type CodigoErroPagamentos = "erro_interno" | "dado_incoerente" | "estado_inconsistente";

export class ErroPagamentos extends Error {
  readonly codigo: CodigoErroPagamentos;
  constructor(codigo: CodigoErroPagamentos, opcoes?: { cause?: unknown }) {
    super(codigo, opcoes);
    this.name = "ErroPagamentos";
    this.codigo = codigo;
  }
}

export type { MotivoDevolucao };

export type EfeitoResolucao =
  | { readonly efeito: "confirmado" }
  | { readonly efeito: "devolver"; readonly motivo: MotivoDevolucao }
  | { readonly efeito: "ja_resolvido" }
  | { readonly efeito: "registrado" }
  | { readonly efeito: "aguardando" }
  | { readonly efeito: "ignorado"; readonly codigo: CodigoIgnorado | "outra_cobranca" }
  | { readonly efeito: "nao_encontrada" };

export type ResultadoLiberacao = "liberado" | "ainda_nao" | "nada_a_fazer";

/** O que o checkout precisa, e só isto: nada de nome, telefone nem horário do cliente. */
export interface DadosDoCheckout {
  readonly cobrancaId: string;
  readonly referencia: string;
  readonly valorCentavos: number;
  readonly servicoNome: string;
  readonly criadoEm: Date;
  readonly reservaAte: Date;
  readonly conexaoId: string;
  readonly mpUsuario: string;
  readonly ambiente: AmbienteMp;
}

export interface Checkout {
  readonly id: string;
  readonly url: string;
}

export interface Pagamentos {
  /** Aplica um pagamento que o MP informou à cobrança (regras da tabela a–m do plano, §7). */
  resolver(
    empresaId: EmpresaId,
    cobrancaId: string,
    recebido: PagamentoRecebido,
  ): Promise<EfeitoResolucao>;
  /** Libera a reserva vencida (proposto → expirado) e encerra a cobrança que nunca teve endereço. */
  liberar(empresaId: EmpresaId, agendamentoId: string): Promise<ResultadoLiberacao>;
  /** Dados para criar o checkout, ou `null` se a cobrança não está `criando` ou a reserva não está `proposto`. */
  dadosDoCheckout(empresaId: EmpresaId, cobrancaId: string): Promise<DadosDoCheckout | null>;
  /** Grava o endereço (só se `criando` e `proposto`). `false` sem gravar nada, ou encerra se a reserva acabou. */
  gravarCheckout(empresaId: EmpresaId, cobrancaId: string, checkout: Checkout): Promise<boolean>;
  /** Desiste do checkout: `proposto` vira `expirado` e a cobrança `criando` vira `encerrada`. */
  desistirDoCheckout(empresaId: EmpresaId, cobrancaId: string): Promise<boolean>;
}

export interface OpcoesPagamentos {
  readonly comEmpresa: ComEmpresa;
}

/** Situações que o MP deixa em aberto: com destino já decidido, não mudam a situação gravada. */
const SITUACOES_SEM_MUDANCA = ["pending", "in_process", "authorized", "rejected", "cancelled"];

interface LinhaCobranca {
  readonly cobrancaId: string;
  readonly agendamentoId: string;
  readonly profissionalId: string;
  readonly referencia: string;
  readonly valorCentavos: number;
  readonly mpUsuario: string;
  readonly ambiente: AmbienteMp;
}

interface LinhaPagamento {
  readonly id: string;
  readonly cobrancaId: string;
  readonly situacao: string;
  readonly valorCentavos: number;
  readonly devolvidoCentavos: number;
  readonly destino: string;
}

interface ErroBanco {
  code?: string;
  constraint?: string;
}

function lerErroBanco(erro: unknown): ErroBanco {
  if (typeof erro !== "object" || erro === null) {
    return {};
  }
  const { code, constraint } = erro as ErroBanco;
  return {
    ...(typeof code === "string" ? { code } : {}),
    ...(typeof constraint === "string" ? { constraint } : {}),
  };
}

/**
 * Recusa de horário (a reserva não pode ser confirmada no horário): só 23P01, que é o que o banco
 * manda para `sobre_bloqueio` e `ocupado`. Um 23514 aqui é defeito interno (o motivo já foi conferido
 * com o profissional e a empresa travados): tem de virar erro, não devolução com motivo errado.
 */
function ehRecusaDeHorario(erro: unknown): boolean {
  const { code } = lerErroBanco(erro);
  return code === "23P01";
}

/**
 * O orçamento já está em outra reserva: a volta de `expirado` tenta prender o orçamento de novo e o
 * índice `propostas_orcamento_usado_idx` recusa (23505). Só esse índice; outro 23505 é defeito.
 */
function ehOrcamentoJaUsado(erro: unknown): boolean {
  const { code, constraint } = lerErroBanco(erro);
  return code === "23505" && constraint === "propostas_orcamento_usado_idx";
}

/** Endereço e identificador do checkout: o que a gravação aceita (o resto nunca chega ao banco). */
function ehCheckoutValido(checkout: Checkout): boolean {
  return (
    typeof checkout.id === "string" &&
    checkout.id.length >= 1 &&
    checkout.id.length <= 200 &&
    typeof checkout.url === "string" &&
    checkout.url.length <= 2000 &&
    enderecoDeCheckoutValido(checkout.url)
  );
}

/** Lê a cobrança com a conta que a recebeu (sem trava: é só para saber quem travar). */
async function lerCobranca(
  tx: Transacao,
  empresaId: EmpresaId,
  cobrancaId: string,
): Promise<LinhaCobranca | null> {
  const { rows } = await tx.query<{
    cobranca_id: string;
    agendamento_id: string;
    profissional_id: string;
    referencia: string;
    valor_centavos: number;
    mp_usuario: string;
    ambiente: AmbienteMp;
  }>(
    `SELECT co.id AS cobranca_id, co.agendamento_id, a.profissional_id, co.referencia,
            co.valor_centavos, m.mp_usuario, m.ambiente
       FROM public.cobrancas co
       JOIN public.agendamentos a ON a.empresa_id = co.empresa_id AND a.id = co.agendamento_id
       JOIN public.mp_conexoes m ON m.empresa_id = co.empresa_id AND m.id = co.conexao_id
      WHERE co.empresa_id = $1 AND co.id = $2`,
    [empresaId, cobrancaId],
  );
  const l = rows[0];
  return l === undefined
    ? null
    : {
        cobrancaId: l.cobranca_id,
        agendamentoId: l.agendamento_id,
        profissionalId: l.profissional_id,
        referencia: l.referencia,
        valorCentavos: l.valor_centavos,
        mpUsuario: l.mp_usuario,
        ambiente: l.ambiente,
      };
}

async function travarEmpresa(tx: Transacao, empresaId: EmpresaId): Promise<boolean> {
  const { rows } = await tx.query<{ ativo: boolean }>(
    "SELECT ativo FROM public.empresas WHERE id = $1 FOR SHARE",
    [empresaId],
  );
  return rows[0]?.ativo === true;
}

async function travarProfissional(tx: Transacao, profissionalId: string): Promise<void> {
  await tx.query("SELECT 1 FROM public.profissionais WHERE id = $1 FOR UPDATE", [profissionalId]);
}

/** Trava o agendamento e devolve o status depois da trava (`null` = não existe nesta empresa). */
async function travarAgendamento(
  tx: Transacao,
  empresaId: EmpresaId,
  agendamentoId: string,
): Promise<string | null> {
  const { rows } = await tx.query<{ status: string }>(
    "SELECT status FROM public.agendamentos WHERE empresa_id = $1 AND id = $2 FOR UPDATE",
    [empresaId, agendamentoId],
  );
  return rows[0]?.status ?? null;
}

async function travarCobranca(
  tx: Transacao,
  empresaId: EmpresaId,
  cobrancaId: string,
): Promise<string | null> {
  const { rows } = await tx.query<{ estado: string }>(
    "SELECT estado FROM public.cobrancas WHERE empresa_id = $1 AND id = $2 FOR UPDATE",
    [empresaId, cobrancaId],
  );
  return rows[0]?.estado ?? null;
}

/** O pagamento pelo id do MP (empresa, mp_pagamento), travado. `null` se ainda não existe. */
async function travarPagamento(
  tx: Transacao,
  empresaId: EmpresaId,
  mpPagamento: string,
): Promise<LinhaPagamento | null> {
  const { rows } = await tx.query<{
    id: string;
    cobranca_id: string;
    situacao: string;
    valor_centavos: number;
    devolvido_centavos: number;
    destino: string;
  }>(
    `SELECT id, cobranca_id, situacao, valor_centavos, devolvido_centavos, destino
       FROM public.pagamentos
      WHERE empresa_id = $1 AND mp_pagamento = $2
        FOR UPDATE`,
    [empresaId, mpPagamento],
  );
  const l = rows[0];
  return l === undefined
    ? null
    : {
        id: l.id,
        cobrancaId: l.cobranca_id,
        situacao: l.situacao,
        valorCentavos: l.valor_centavos,
        devolvidoCentavos: l.devolvido_centavos,
        destino: l.destino,
      };
}

/**
 * Grava o pagamento. Linha existente: atualiza sem voltar atrás (`refunded` nunca sai; com destino
 * já decidido, as situações em aberto não mudam a que está gravada; devolvido só sobe; taxa e
 * líquido só mudam se vierem). Com destino `nenhum` a situação recebida é gravada sempre, inclusive
 * `cancelled` e `rejected` (senão a conferência consultaria o pagamento para sempre).
 * `destino` nulo = manter. Linha nova: insere com o destino dado (padrão `nenhum`).
 */
async function gravarPagamento(
  tx: Transacao,
  empresaId: EmpresaId,
  cobrancaId: string,
  linha: LinhaPagamento | null,
  recebido: PagamentoRecebido,
  destino: "nenhum" | "confirmou" | "devolver" | null,
): Promise<string> {
  if (linha !== null) {
    await tx.query(
      `UPDATE public.pagamentos SET
         situacao = CASE
           WHEN situacao = 'refunded' THEN situacao
           WHEN destino <> 'nenhum' AND $3::text = ANY ($4::text[]) THEN situacao
           ELSE $3::text END,
         devolvido_centavos = greatest(devolvido_centavos, $5::integer),
         taxa_centavos = coalesce($6::integer, taxa_centavos),
         liquido_centavos = coalesce($7::integer, liquido_centavos),
         aprovado_em = coalesce(aprovado_em, $8::timestamptz),
         destino = coalesce($9::text, destino)
       WHERE empresa_id = $1 AND id = $2`,
      [
        empresaId,
        linha.id,
        recebido.situacao,
        SITUACOES_SEM_MUDANCA,
        recebido.devolvidoCentavos,
        recebido.taxaCentavos,
        recebido.liquidoCentavos,
        recebido.aprovadoEm,
        destino,
      ],
    );
    return linha.id;
  }
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO public.pagamentos
       (empresa_id, cobranca_id, mp_pagamento, situacao, valor_centavos, devolvido_centavos,
        taxa_centavos, liquido_centavos, aprovado_em, destino)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING id`,
    [
      empresaId,
      cobrancaId,
      recebido.mpPagamento,
      recebido.situacao,
      recebido.valorCentavos,
      recebido.devolvidoCentavos,
      recebido.taxaCentavos,
      recebido.liquidoCentavos,
      recebido.aprovadoEm,
      destino ?? "nenhum",
    ],
  );
  const id = rows[0]?.id;
  if (id === undefined) {
    throw new Error("sem_id");
  }
  return id;
}

/** Devolve o pagamento: destino `devolver` e a linha de devolução com o valor dele. */
async function devolverPagamento(
  tx: Transacao,
  empresaId: EmpresaId,
  cobrancaId: string,
  linha: LinhaPagamento | null,
  recebido: PagamentoRecebido,
  motivo: MotivoDevolucao,
): Promise<EfeitoResolucao> {
  const pagamentoId = await gravarPagamento(tx, empresaId, cobrancaId, linha, recebido, "devolver");
  await tx.query(
    `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
     VALUES ($1, $2, $3, $4)`,
    [empresaId, pagamentoId, motivo, recebido.valorCentavos],
  );
  return { efeito: "devolver", motivo };
}

/** Confirma: o pagamento `confirmou` ANTES do agendamento; depois a cobrança `paga`. */
async function confirmarPagamento(
  tx: Transacao,
  empresaId: EmpresaId,
  lida: LinhaCobranca,
  linha: LinhaPagamento | null,
  recebido: PagamentoRecebido,
): Promise<void> {
  await gravarPagamento(tx, empresaId, lida.cobrancaId, linha, recebido, "confirmou");
  // `conferir_em` fica como está ao pagar: a conferência (PR B) ainda precisa ler estorno depois.
  await tx.query(
    "UPDATE public.agendamentos SET status = 'confirmado' WHERE empresa_id = $1 AND id = $2",
    [empresaId, lida.agendamentoId],
  );
  await tx.query("UPDATE public.cobrancas SET estado = 'paga' WHERE empresa_id = $1 AND id = $2", [
    empresaId,
    lida.cobrancaId,
  ]);
}

/**
 * As regras da tabela a–m, na primeira que casa. Chamada com as travas já tomadas e com o status do
 * agendamento lido depois delas.
 */
async function aplicarRegras(
  tx: Transacao,
  empresaId: EmpresaId,
  lida: LinhaCobranca,
  recebido: PagamentoRecebido,
  ativo: boolean,
  statusAgendamento: string,
): Promise<EfeitoResolucao> {
  const cobrancaId = lida.cobrancaId;
  const linha = await travarPagamento(tx, empresaId, recebido.mpPagamento);
  const avaliacao = avaliarPagamento(
    {
      referencia: lida.referencia,
      recebedor: lida.mpUsuario,
      ambiente: lida.ambiente,
      valorCentavos: lida.valorCentavos,
    } satisfies CobrancaEsperada,
    recebido,
  );

  // a. Não é desta cobrança (referência, conta ou ambiente): nada gravado.
  if (avaliacao.tipo === "ignorar" && avaliacao.codigo !== "nao_aprovado") {
    return { efeito: "ignorado", codigo: avaliacao.codigo };
  }
  // b. O mesmo pagamento do MP já está em outra cobrança: nada gravado.
  if (linha !== null && linha.cobrancaId !== cobrancaId) {
    return { efeito: "ignorado", codigo: "outra_cobranca" };
  }
  // Valor do pagamento é imutável: outro valor para o mesmo pagamento é dado incoerente.
  if (linha !== null && linha.valorCentavos !== recebido.valorCentavos) {
    throw new ErroPagamentos("dado_incoerente");
  }
  // c. Já tem destino: atualiza a situação (sem voltar atrás) e não decide de novo.
  if (linha !== null && linha.destino !== "nenhum") {
    await gravarPagamento(tx, empresaId, cobrancaId, linha, recebido, null);
    return { efeito: "ja_resolvido" };
  }
  // d. Recusado ou cancelado: atualiza a linha se existir; não entrou dinheiro.
  if (avaliacao.tipo === "ignorar") {
    if (linha !== null) {
      await gravarPagamento(tx, empresaId, cobrancaId, linha, recebido, null);
    }
    return { efeito: "ignorado", codigo: "nao_aprovado" };
  }
  // e. Ainda não decidido: espera.
  if (avaliacao.tipo === "aguardar") {
    await gravarPagamento(tx, empresaId, cobrancaId, linha, recebido, "nenhum");
    return { efeito: "aguardando" };
  }
  // f. Estornado, contestado ou em mediação: registra, sem confirmar.
  if (avaliacao.tipo === "registrar") {
    await gravarPagamento(tx, empresaId, cobrancaId, linha, recebido, "nenhum");
    return { efeito: "registrado" };
  }
  // g. Resposta velha de um pagamento que já foi estornado ou devolvido em parte: nada a fazer.
  if (
    linha !== null &&
    (linha.situacao === "refunded" ||
      linha.situacao === "charged_back" ||
      linha.devolvidoCentavos > 0)
  ) {
    return { efeito: "registrado" };
  }
  // h. Valor ou moeda diferentes do cobrado: devolve.
  if (avaliacao.tipo === "devolver") {
    return devolverPagamento(tx, empresaId, cobrancaId, linha, recebido, "valor_diferente");
  }
  // i. Já há outro pagamento confirmado para esta cobrança: devolve este.
  const { rows: confirmados } = await tx.query(
    "SELECT 1 FROM public.pagamentos WHERE empresa_id = $1 AND cobranca_id = $2 AND destino = 'confirmou'",
    [empresaId, cobrancaId],
  );
  if (confirmados.length > 0) {
    return devolverPagamento(tx, empresaId, cobrancaId, linha, recebido, "pagamento_repetido");
  }
  // j. A reserva foi cancelada: devolve.
  if (statusAgendamento === "cancelado") {
    return devolverPagamento(tx, empresaId, cobrancaId, linha, recebido, "reserva_cancelada");
  }
  // k. Reserva ainda proposta (mesmo passada dos 15 min): confirma.
  if (statusAgendamento === "proposto") {
    await confirmarPagamento(tx, empresaId, lida, linha, recebido);
    return { efeito: "confirmado" };
  }
  // l/m. Reserva venceu e o horário foi liberado: confirma se ainda cabe, senão devolve.
  if (statusAgendamento === "expirado") {
    const { rows } = await tx.query<{ futuro: boolean; motivo: string | null }>(
      `SELECT lower(a.periodo) > clock_timestamp() AS futuro,
              app.motivo_fora_da_agenda(a.profissional_id, a.periodo, a.id) AS motivo
         FROM public.agendamentos a
        WHERE a.empresa_id = $1 AND a.id = $2`,
      [empresaId, lida.agendamentoId],
    );
    const agora = rows[0];
    const cabe = ativo && agora?.futuro === true && agora.motivo === null;
    let motivo: MotivoDevolucao = "horario_ocupado";
    if (cabe) {
      await tx.query("SAVEPOINT resolver_confirmar");
      try {
        await confirmarPagamento(tx, empresaId, lida, linha, recebido);
        await tx.query("RELEASE SAVEPOINT resolver_confirmar");
        return { efeito: "confirmado" };
      } catch (erro) {
        if (ehRecusaDeHorario(erro)) {
          motivo = "horario_ocupado";
        } else if (ehOrcamentoJaUsado(erro)) {
          motivo = "orcamento_usado";
        } else {
          throw erro;
        }
        await tx.query("ROLLBACK TO SAVEPOINT resolver_confirmar");
      }
    }
    // Depois de um ROLLBACK TO do savepoint, `linha` continua valendo: é o estado antes da tentativa.
    return devolverPagamento(tx, empresaId, cobrancaId, linha, recebido, motivo);
  }
  // Confirmado ou remarcado sem nenhum pagamento confirmado: a conta não fecha.
  throw new ErroPagamentos("estado_inconsistente");
}

/**
 * Fábrica dos pagamentos sobre o `comEmpresa` injetado (os testes passam um pool pequeno; a
 * aplicação, o padrão). Cada método é uma transação própria.
 */
export function criarPagamentos({ comEmpresa }: OpcoesPagamentos): Pagamentos {
  async function executar<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (erro) {
      if (erro instanceof ErroPagamentos) {
        throw erro;
      }
      throw new ErroPagamentos("erro_interno", { cause: erro });
    }
  }

  return {
    resolver(empresaId, cobrancaId, recebido) {
      return executar(() =>
        comEmpresa(
          empresaId,
          async (tx): Promise<EfeitoResolucao> => {
            const lida = await lerCobranca(tx, empresaId, cobrancaId);
            if (lida === null) {
              return { efeito: "nao_encontrada" };
            }
            const ativo = await travarEmpresa(tx, empresaId);
            await travarProfissional(tx, lida.profissionalId);
            const status = await travarAgendamento(tx, empresaId, lida.agendamentoId);
            if (status === null) {
              throw new ErroPagamentos("estado_inconsistente");
            }
            if ((await travarCobranca(tx, empresaId, cobrancaId)) === null) {
              return { efeito: "nao_encontrada" };
            }
            return aplicarRegras(tx, empresaId, lida, recebido, ativo, status);
          },
          { atorId: ATOR_PAGAMENTO },
        ),
      );
    },

    liberar(empresaId, agendamentoId) {
      return executar(() =>
        comEmpresa(
          empresaId,
          async (tx): Promise<ResultadoLiberacao> => {
            const status = await travarAgendamento(tx, empresaId, agendamentoId);
            if (status !== "proposto") {
              return "nada_a_fazer";
            }
            // Libera se a reserva acabou e (a cobrança nunca teve endereço, ou o MP respondeu depois
            // do fim, ou passou a folga). Cobrança `aguardando` continua `aguardando`.
            const { rows } = await tx.query<{ id: string; estado: string; libera: boolean }>(
              `SELECT c.id, c.estado,
                      (clock_timestamp() >= c.reserva_ate
                       AND (c.estado = 'criando'
                            OR c.consultada_em >= c.reserva_ate
                            OR clock_timestamp()
                               >= c.reserva_ate + make_interval(secs => $3::integer))) AS libera
                 FROM public.cobrancas c
                WHERE c.empresa_id = $1 AND c.agendamento_id = $2
                  FOR UPDATE`,
              [empresaId, agendamentoId, FOLGA_LIBERAR_S],
            );
            const cobranca = rows[0];
            if (cobranca === undefined) {
              throw new ErroPagamentos("estado_inconsistente");
            }
            if (!cobranca.libera) {
              return "ainda_nao";
            }
            await tx.query(
              "UPDATE public.agendamentos SET status = 'expirado' WHERE empresa_id = $1 AND id = $2",
              [empresaId, agendamentoId],
            );
            if (cobranca.estado === "criando") {
              await tx.query(
                "UPDATE public.cobrancas SET estado = 'encerrada' WHERE empresa_id = $1 AND id = $2",
                [empresaId, cobranca.id],
              );
            }
            return "liberado";
          },
          { atorId: ATOR_PAGAMENTO },
        ),
      );
    },

    dadosDoCheckout(empresaId, cobrancaId) {
      return executar(() =>
        comEmpresa(empresaId, async (tx): Promise<DadosDoCheckout | null> => {
          const { rows } = await tx.query<{
            cobranca_id: string;
            referencia: string;
            valor_centavos: number;
            servico_nome: string;
            criado_em: Date;
            reserva_ate: Date;
            conexao_id: string;
            mp_usuario: string;
            ambiente: AmbienteMp;
          }>(
            `SELECT co.id AS cobranca_id, co.referencia, co.valor_centavos, s.nome AS servico_nome,
                    co.criado_em, co.reserva_ate, co.conexao_id, m.mp_usuario, m.ambiente
               FROM public.cobrancas co
               JOIN public.agendamentos a ON a.empresa_id = co.empresa_id AND a.id = co.agendamento_id
               JOIN public.servicos s ON s.empresa_id = a.empresa_id AND s.id = a.servico_id
               JOIN public.mp_conexoes m ON m.empresa_id = co.empresa_id AND m.id = co.conexao_id
              WHERE co.empresa_id = $1 AND co.id = $2
                AND co.estado = 'criando' AND a.status = 'proposto'
                AND NOT (${NASCEU_EM_TESTE_COM_CONTA_REAL})`,
            [empresaId, cobrancaId],
          );
          const l = rows[0];
          if (l === undefined) {
            return null;
          }
          return {
            cobrancaId: l.cobranca_id,
            referencia: l.referencia,
            valorCentavos: l.valor_centavos,
            servicoNome: l.servico_nome,
            criadoEm: l.criado_em,
            reservaAte: l.reserva_ate,
            conexaoId: l.conexao_id,
            mpUsuario: l.mp_usuario,
            ambiente: l.ambiente,
          };
        }),
      );
    },

    gravarCheckout(empresaId, cobrancaId, checkout) {
      if (!ehCheckoutValido(checkout)) {
        return Promise.resolve(false);
      }
      return executar(() =>
        comEmpresa(
          empresaId,
          async (tx): Promise<boolean> => {
            const agendamentoId = await agendamentoDaCobranca(tx, empresaId, cobrancaId);
            if (agendamentoId === null) {
              return false;
            }
            const status = await travarAgendamento(tx, empresaId, agendamentoId);
            const estado = await travarCobranca(tx, empresaId, cobrancaId);
            if (estado !== "criando") {
              return false;
            }
            if (status !== "proposto") {
              // A reserva já não vale (cancelada, liberada): a cobrança não recebe endereço.
              await tx.query(
                "UPDATE public.cobrancas SET estado = 'encerrada' WHERE empresa_id = $1 AND id = $2",
                [empresaId, cobrancaId],
              );
              return false;
            }
            await tx.query(
              `UPDATE public.cobrancas
                  SET estado = 'aguardando', checkout_id = $3, checkout_url = $4,
                      conferir_em = criado_em + make_interval(mins => $5::int)
                WHERE empresa_id = $1 AND id = $2`,
              [empresaId, cobrancaId, checkout.id, checkout.url, CONFERENCIAS_MIN[0]],
            );
            return true;
          },
          { atorId: ATOR_PAGAMENTO },
        ),
      );
    },

    desistirDoCheckout(empresaId, cobrancaId) {
      return executar(() =>
        comEmpresa(
          empresaId,
          async (tx): Promise<boolean> => {
            const agendamentoId = await agendamentoDaCobranca(tx, empresaId, cobrancaId);
            if (agendamentoId === null) {
              return false;
            }
            const status = await travarAgendamento(tx, empresaId, agendamentoId);
            const estado = await travarCobranca(tx, empresaId, cobrancaId);
            if (estado !== "criando") {
              return false;
            }
            if (status === "proposto") {
              // Antes de encerrar a cobrança: o gatilho só expira com ela ainda `criando`.
              await tx.query(
                "UPDATE public.agendamentos SET status = 'expirado' WHERE empresa_id = $1 AND id = $2",
                [empresaId, agendamentoId],
              );
            }
            await tx.query(
              "UPDATE public.cobrancas SET estado = 'encerrada' WHERE empresa_id = $1 AND id = $2",
              [empresaId, cobrancaId],
            );
            return true;
          },
          { atorId: ATOR_PAGAMENTO },
        ),
      );
    },
  };
}

/** O agendamento da cobrança, lido sem trava (só para saber o que travar, na ordem certa). */
async function agendamentoDaCobranca(
  tx: Transacao,
  empresaId: EmpresaId,
  cobrancaId: string,
): Promise<string | null> {
  const { rows } = await tx.query<{ agendamento_id: string }>(
    "SELECT agendamento_id FROM public.cobrancas WHERE empresa_id = $1 AND id = $2",
    [empresaId, cobrancaId],
  );
  return rows[0]?.agendamento_id ?? null;
}
